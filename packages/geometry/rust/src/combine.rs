//! Combines areas. linesweeper finds where their outlines cross and what each piece between crossings has on either side.
//! The outline of the result is then walked here, piece by piece, so that it is known which side of the input every piece
//! is from: `sides` makes whole sides of them again.

use std::{
    f64::consts::TAU,
    ops::{Add, AddAssign},
    sync::atomic::{AtomicU32, Ordering},
};

use kurbo::{BezPath, CubicBez, ParamCurve, ParamCurveDeriv, Point, Vec2, common::solve_quadratic};
use linesweeper::{
    SegIdx, Segments,
    curve::solve_t_for_y,
    topology::{Topology, WindingNumber},
};
use rustc_hash::FxHashMap;
use smallvec::SmallVec;

use crate::curves::{Frame, Side};
use crate::sides::{NOTHING, Piece, whole_sides};

/// The sides of a closed line, each from where the one before it ends.
pub type Contour = Vec<Side>;

/// What becomes of areas that lie over each other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    /// All of them.
    Unite,
    /// The first without the others.
    Subtract,
    /// What all share.
    Intersect,
    /// What an odd number of them covers.
    Exclude,
}

/// Which places the outline of an area holds: those it goes round at all, an odd number of times, or more often with the
/// place on its right, where y points down, than the other way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fill {
    NonZero,
    EvenOdd,
    Right,
}

impl Fill {
    fn holds(self, winding: i32) -> bool {
        match self {
            Fill::NonZero => winding != 0,
            Fill::EvenOdd => winding % 2 != 0,
            Fill::Right => winding > 0,
        }
    }
}

/// The outline of `areas`, whose points are finite, combined for a fill by the nonzero rule: every line has the area on
/// its right where y points down, holes the other way round. A side is one of the input or a part of one, within a
/// ten-millionth of the size of all areas. It ends where a side of the input does, or where the outline goes on along
/// another one. What is thinner than that is left out. In outlines of thousands of sides that run close to each other, some
/// may be a hundred-thousandth off. None where linesweeper finds no crossings that hold together.
pub fn combine(areas: &[Vec<Contour>], how: How, fill: Fill) -> Option<Vec<Contour>> {
    let contours = traced(areas, how, fill)?;
    Some(contours.into_iter().map(|contour| contour.into_iter().map(|(_, side)| side).collect()).collect())
}

/// What [`combine`] says, with the side of the input that each side is from. Those without a length do not count.
pub fn traced(areas: &[Vec<Contour>], how: How, fill: Fill) -> Option<Vec<Vec<(usize, Side)>>> {
    let points = areas.iter().flatten().flatten().flat_map(|Side { curve, .. }| [curve.p0, curve.p1, curve.p2, curve.p3]);
    let Some(frame) = Frame::around(points) else {
        return Some(vec![]);
    };

    // linesweeper 0.5.0 on rare occasions puts a crossing beside its curves. It goes from top to bottom, and the same
    // outlines turned by a quarter, which rounds nothing, are another matter to it.
    let mut turned: Vec<Vec<Contour>> = areas
        .iter()
        .map(|contours| contours.iter().map(|contour| contour.iter().map(|side| side.map(|point| frame.place(point))).collect()).collect())
        .collect();
    let first = FIRST_TURN.load(Ordering::Relaxed) % 4;
    for side in turned.iter_mut().flatten().flatten() {
        *side = (0..first).fold(*side, |side, _| side.map(quarter));
    }

    let mut best: Option<Swept> = None;
    for quarters in first..first + 4 {
        if let Some(mut found) = swept(&turned, how, fill)
            && best.as_ref().is_none_or(|best| found.beside < best.beside)
        {
            for (_, side) in found.contours.iter_mut().flatten() {
                *side = side.map(|point| frame.restore((0..(8 - quarters) % 4).fold(point, |point, _| quarter(point))));
            }

            best = Some(found);
        }

        if best.as_ref().is_some_and(|best| best.beside <= NOTHING) {
            break;
        }

        for side in turned.iter_mut().flatten().flatten() {
            *side = side.map(quarter);
        }
    }

    best.map(|best| best.contours)
}

/// By how many quarters outlines are turned at first. For linesweeper, which breaks off on rare ones.
pub static FIRST_TURN: AtomicU32 = AtomicU32::new(0);

fn quarter(point: Point) -> Point {
    Point::new(-point.y, point.x)
}

/// The outline of areas in the size of a [`Frame`], and how far beside their curves its points may lie.
struct Swept {
    contours: Vec<Vec<(usize, Side)>>,
    beside: f64,
}

/// What [`combine`] says, for areas in the size of a [`Frame`].
fn swept(areas: &[Vec<Contour>], how: How, fill: Fill) -> Option<Swept> {
    let mut sources = vec![];
    let mut parts = vec![];
    let paths: Vec<BezPath> = areas.iter().map(|contours| path_of(contours, &mut sources, &mut parts)).collect();
    let topology = Topology::<Cover>::from_paths(paths.iter().zip(0..), CLOSE).ok()?;
    let count = areas.len();
    let inside = |cover: &Cover| {
        let mut covering = cover.0.iter().filter(|(_, winding)| fill.holds(*winding)).map(|(area, _)| *area);
        match how {
            How::Unite => covering.next().is_some(),
            How::Subtract => covering.next() == Some(0) && covering.next().is_none(),
            How::Intersect => covering.count() == count,
            How::Exclude => covering.count() % 2 != 0,
        }
    };
    let (pieces, beside) = boundary(&topology, &sources, &parts, inside)?;
    Some(Swept { contours: walk(&pieces, &sources)?.into_iter().filter_map(|pieces| whole_sides(pieces, &sources)).collect(), beside })
}

/// How near to each other curves count as touching, in the size of a [`Frame`].
const CLOSE: f64 = 1e-6;

/// How far beside its curves a crossing may lie, in the size of a [`Frame`], where every way to look for it has one that
/// lies farther off than [`NOTHING`]: a hundred-thousandth of all of it.
const BESIDE: f64 = 1e-2;

/// `contours` as a path; its sides go to `sources` in order, and what the path has of them to `parts`.
fn path_of(contours: &[Contour], sources: &mut Vec<Side>, parts: &mut Vec<Part>) -> BezPath {
    let mut path = BezPath::new();
    for contour in contours {
        let sides = contour.iter().copied().filter(|side| side.length() > 0.0);
        for (index, side) in sides.enumerate() {
            if index == 0 {
                path.move_to(side.curve.p0);
            }

            let source = sources.len();
            if side.straight {
                path.line_to(side.curve.p3);
                parts.push(Part { source, from: 0.0, to: 1.0, curve: side.curve });
            } else {
                for part in rising_parts(source, side.curve) {
                    path.curve_to(part.curve.p1, part.curve.p2, part.curve.p3);
                    parts.push(part);
                }
            }

            sources.push(side);
        }
    }

    path
}

/// A part of a side, from `from` to `to` along it.
struct Part {
    source: usize,
    from: f64,
    to: f64,
    curve: CubicBez,
}

/// `curve` cut where it turns back up or down, and further until no control point lies higher or lower than both ends of
/// its part. linesweeper 0.5.0 would move such a point, and the curve with it, when it looks for crossings.
fn rising_parts(source: usize, curve: CubicBez) -> Vec<Part> {
    let [a, b, c] = [curve.p1.y - curve.p0.y, curve.p2.y - curve.p1.y, curve.p3.y - curve.p2.y];
    let turns = solve_quadratic(a, 2.0 * (b - a), a - 2.0 * b + c);
    let mut cuts: SmallVec<[f64; 4]> = [0.0, 1.0].into_iter().chain(turns.iter().copied().filter(|t| (1e-9..1.0 - 1e-9).contains(t))).collect();
    cuts.sort_by(f64::total_cmp);
    let mut parts = vec![];
    for pair in cuts.windows(2) {
        let mut left = vec![(pair[0], pair[1])];
        while let Some((from, to)) = left.pop() {
            let mut curve = if (from, to) == (0.0, 1.0) { curve } else { curve.subsegment(from..to) };
            // Level where it turns, whatever rounding says.
            if turns.contains(&from) {
                curve.p1.y = curve.p0.y;
            }

            if turns.contains(&to) {
                curve.p2.y = curve.p3.y;
            }

            let (low, high) = (curve.p0.y.min(curve.p3.y), curve.p0.y.max(curve.p3.y));
            let rises = [curve.p1.y, curve.p2.y].iter().all(|y| (low..=high).contains(y));
            if rises || (to - from) < LEAST {
                parts.push(Part { source, from, to, curve });
            } else {
                let middle = (from + to) / 2.0;
                left.extend([(middle, to), (from, middle)]);
            }
        }
    }

    parts
}

/// Parts of a side this short are not cut further.
const LEAST: f64 = 1e-6;

/// How often the outline of each area goes round a place, for the areas it goes round at all, in order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Cover(SmallVec<[(u32, i32); 2]>);

impl WindingNumber for Cover {
    type Tag = u32;

    fn single(area: u32, positive: bool) -> Self {
        Cover(SmallVec::from_slice(&[(area, if positive { 1 } else { -1 })]))
    }

    fn of_tag(&self, area: u32) -> Self {
        Cover(self.0.iter().filter(|(other, _)| *other == area).copied().collect())
    }
}

impl AddAssign for Cover {
    fn add_assign(&mut self, other: Self) {
        for (area, winding) in other.0 {
            match self.0.binary_search_by_key(&area, |(area, _)| *area) {
                Err(index) => self.0.insert(index, (area, winding)),
                Ok(index) if self.0[index].1 == -winding => {
                    self.0.remove(index);
                }
                Ok(index) => self.0[index].1 += winding,
            }
        }
    }
}

impl Add for Cover {
    type Output = Self;

    fn add(mut self, other: Self) -> Self {
        self += other;
        self
    }
}

/// The pieces with `inside` on one side only, each running so that it lies on their right, and how far beside their sides
/// they end at most.
fn boundary(topology: &Topology<Cover>, sources: &[Side], parts: &[Part], inside: impl Fn(&Cover) -> bool) -> Option<(Vec<Piece>, f64)> {
    let origins = origins(&topology.segments, parts)?;
    let mut pieces = vec![];
    let mut most: f64 = 0.0;
    for index in topology.segment_indices() {
        let (first, second) = (index.first_half(), index.second_half());
        let right = inside(topology.winding_clockwise(first));
        if right == inside(topology.winding_counter_clockwise(first)) {
            continue;
        }

        let (from, to) = if right { (first, second) } else { (second, first) };
        let [from, to] = [from, to].map(|half| topology.point(half).to_kurbo());
        let segment = topology.orig_seg[index];
        let (_, part) = origins[origins.binary_search_by_key(&segment, |(segment, _)| *segment).ok()?];
        let [(start, before), (end, after)] = [from, to].map(|point| part.place(point, sources));
        most = most.max(before).max(after);
        pieces.push(Piece { from, to, source: part.source, start, end });
    }

    if most > BESIDE {
        return None;
    }

    // Where a point of the input lies at one of these, that is where it is.
    let mut own: FxHashMap<Key, Point> = FxHashMap::default();
    for piece in &pieces {
        let curve = sources[piece.source].curve;
        for point in [piece.from, piece.to] {
            if let Some(end) = [curve.p0, curve.p3].into_iter().find(|end| (*end - point).hypot2() <= (4.0 * CLOSE).powi(2)) {
                own.entry(key(point)).or_insert(end);
            }
        }
    }

    for piece in &mut pieces {
        let source = &sources[piece.source];
        for (point, at) in [(&mut piece.from, &mut piece.start), (&mut piece.to, &mut piece.end)] {
            if let Some(end) = own.get(&key(*point)) {
                *point = *end;
            }

            // The side may come through its own end on its way, too.
            let ends = |end: f64| source.point(end) == *point && (source.point((*at + end) / 2.0) - *point).hypot2() <= (4.0 * CLOSE).powi(2);
            if let Some(end) = [0.0, 1.0].into_iter().find(|end| ends(*end)) {
                *at = end;
            }
        }
    }

    Some((pieces, most))
}

impl Part {
    /// How far along its side `point` lies, and how far beside this part.
    fn place(&self, point: Point, sources: &[Side]) -> (f64, f64) {
        let source = &sources[self.source];
        if source.straight {
            let (at, distance) = source.nearest(point);
            return (at, distance.sqrt());
        }

        let (up, curve) = if self.curve.p0.y <= self.curve.p3.y { (true, self.curve) } else { (false, turned(self.curve)) };
        let share = if curve.p0.y < curve.p3.y { solve_t_for_y(curve, point.y.clamp(curve.p0.y, curve.p3.y)) } else { 0.5 };
        let mut at = self.from + if up { share } else { 1.0 - share } * (self.to - self.from);
        // Where the side is almost level its height says little of the place.
        let along = source.curve.deriv();
        for _ in 0..8 {
            let off = source.point(at) - point;
            if off.hypot2() <= CLOSE.powi(2) {
                return (at, off.hypot());
            }

            let slope = along.eval(at).to_vec2();
            at = (at - off.dot(slope) / slope.hypot2().max(f64::MIN_POSITIVE)).clamp(self.from, self.to);
        }

        let (share, distance) = Side { curve: self.curve, straight: false }.nearest(point);
        (self.from + share * (self.to - self.from), distance.sqrt())
    }
}

/// The part that each segment of linesweeper is, in the order of the segments.
fn origins<'a>(segments: &Segments, parts: &'a [Part]) -> Option<Vec<(SegIdx, &'a Part)>> {
    // Nearly always there is one for each.
    if parts.len() == segments.len() && segments.indices().zip(parts).all(|(index, part)| segments.oriented_start(index).to_kurbo() == part.curve.p0)
    {
        return Some(segments.indices().zip(parts).collect());
    }

    let mut origins = Vec::with_capacity(segments.len());
    let mut indices = segments.indices();
    for part in parts {
        for _ in 0..segment_count(part) {
            origins.push((indices.next()?, part));
        }
    }

    indices.next().is_none().then_some(origins)
}

/// How many segments linesweeper makes of `part`: more than one of a curve that rounding makes turn, none of one without a length.
fn segment_count(part: &Part) -> usize {
    let mut path = BezPath::with_capacity(2);
    path.move_to(part.curve.p0);
    path.curve_to(part.curve.p1, part.curve.p2, part.curve.p3);
    let mut alone = Segments::default();
    // An open path is no error here.
    let _ = alone.add_non_closed_bez_path(&path);
    alone.len()
}

/// `pieces` one after another as closed lines, none of which comes through a point twice.
fn walk(pieces: &[Piece], sources: &[Side]) -> Option<Vec<Vec<Piece>>> {
    let mut leaving: FxHashMap<Key, SmallVec<[usize; 2]>> = FxHashMap::default();
    for (index, piece) in pieces.iter().enumerate() {
        leaving.entry(key(piece.from)).or_default().push(index);
    }

    let mut loops = vec![];
    let mut used = vec![false; pieces.len()];
    for first in 0..pieces.len() {
        if used[first] {
            continue;
        }

        let mut way: Vec<usize> = vec![];
        let mut passed: FxHashMap<Key, usize> = FxHashMap::default();
        let mut next = first;
        loop {
            used[next] = true;
            passed.insert(key(pieces[next].from), way.len());
            way.push(next);
            let at = key(pieces[next].to);
            if let Some(&index) = passed.get(&at) {
                let closed = way.split_off(index);
                for piece in &closed {
                    passed.remove(&key(pieces[*piece].from));
                }

                loops.push(closed.into_iter().map(|index| pieces[index].clone()).collect());
                if way.is_empty() {
                    break;
                }
            }

            let choices = leaving.get_mut(&at)?;
            choices.retain(|index| !used[*index]);
            next = match choices.as_slice() {
                [] => return None,
                [only] => *only,
                several => {
                    let back = pieces[next].side(sources).turned().direction().atan2();
                    // How far to turn over the area, from the way back.
                    let turn = |index: usize| {
                        let turn = (back - pieces[index].side(sources).direction().atan2()).rem_euclid(TAU);
                        if turn < 1e-9 { TAU } else { turn }
                    };
                    several.iter().copied().min_by(|a, b| turn(*a).total_cmp(&turn(*b)))?
                }
            };
        }
    }

    Some(loops)
}

type Key = (u64, u64);

/// linesweeper has one point for all pieces that meet there.
fn key(point: Point) -> Key {
    // Zero has a sign.
    ((point.x + 0.0).to_bits(), (point.y + 0.0).to_bits())
}

impl Side {
    /// The way the side leaves its start.
    fn direction(&self) -> Vec2 {
        let CubicBez { p0, p1, p2, p3 } = self.curve;
        [p1 - p0, p2 - p0, p3 - p0].into_iter().find(|way| way.hypot2() > CLOSE.powi(2)).unwrap_or(p3 - p0)
    }

    fn turned(&self) -> Self {
        Side { curve: turned(self.curve), ..*self }
    }
}

fn turned(CubicBez { p0, p1, p2, p3 }: CubicBez) -> CubicBez {
    CubicBez::new(p3, p2, p1, p0)
}
