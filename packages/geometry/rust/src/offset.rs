//! Outlines that run at a distance from others.
//!
//! Every closed line is led along at the distance as it is, with arcs or points around its corners, through whatever
//! comes in between. How often such a line goes round a place tells whether that lies within the distance: where the area
//! and a disc of that radius around the place have no holes, it is the number of parts they share. A hole that such a disc
//! covers would be the exception, and nothing remains of one that is not larger than the disc.

use std::f64::consts::{FRAC_PI_2, PI, TAU};

use kurbo::{BezPath, CubicBez, ParamCurveArea, PathEl, Point, Vec2, common::solve_cubic, offset::offset_cubic};
use smallvec::SmallVec;

use crate::combine::{Contour, Fill, How, combine, traced};
use crate::curves::Side;

/// How far to move outlines, and how.
pub struct Asked {
    /// Outwards, or less than nothing for inwards. Of a line, to its left where y points down.
    pub distance: f64,
    /// How far curves may be off.
    pub tolerance: f64,
    /// Corners stay pointed unless they would stand out too far, or else become arcs.
    pub pointed: bool,
}

/// The outline of what lies within the distance of `areas`, contours to fill by the nonzero rule, or of `lines`; for less
/// than nothing the outline of what of `areas` lies farther than that from their edge. None where that cannot be told.
pub fn moved(areas: &[Contour], lines: &[Contour], asked: &Asked) -> Option<Vec<Contour>> {
    // Where lines meet in a way that linesweeper cannot sort out, they do not a little farther on.
    let nearby = [0.0, 0.25, -0.25, 0.5, -0.5].map(|by| Asked { distance: asked.distance + by * asked.tolerance, ..*asked });
    nearby.iter().find_map(|asked| moved_by(areas, lines, asked))
}

fn moved_by(areas: &[Contour], lines: &[Contour], asked: &Asked) -> Option<Vec<Contour>> {
    // Areas that only just touch come out side by side the first time.
    let whole = combine(&[combine(&[areas.to_vec()], How::Unite, Fill::NonZero)?], How::Unite, Fill::NonZero)?;
    if asked.distance == 0.0 {
        return Some(whole);
    }

    // Outwards, holes close; inwards, what is no larger than the disc vanishes.
    let vanishes = |contour: &Contour| {
        let area = area(contour) * -asked.distance.signum();
        area > 0.0 && area <= PI * asked.distance.powi(2)
    };
    let mut rough: Vec<Contour> = whole.iter().filter(|contour| !vanishes(contour)).map(|contour| led_around(contour, asked)).collect();
    if asked.distance > 0.0 {
        rough.extend(lines.iter().filter_map(|line| both_sides(line, asked)).map(|(line, _)| line));
    }

    let mut found = combine(&[rough], How::Unite, Fill::Right)?;
    found.retain(|contour| is_wide(contour.iter(), asked));
    Some(found)
}

/// Whether a closed line is not a hair that is there only because a line came back beside itself a little off.
fn is_wide<'a>(sides: impl Iterator<Item = &'a Side>, asked: &Asked) -> bool {
    let (area, length) = sides.fold((0.0, 0.0), |(area, length), side| (area + side.curve.signed_area(), length + side.length()));
    area.abs() > asked.tolerance * length
}

/// The lines at the distance from `line` on one side of it, where nothing else of the line is nearer.
pub fn beside(line: &Contour, asked: &Asked) -> Option<Vec<Contour>> {
    let line = if asked.distance < 0.0 { backwards(line) } else { line.clone() };
    let Some((rough, own)) = both_sides(&line, &Asked { distance: asked.distance.abs(), ..*asked }) else {
        return Some(vec![]);
    };

    let mut found = vec![];
    for contour in traced(&[vec![rough]], How::Unite, Fill::Right)? {
        if !is_wide(contour.iter().map(|(_, side)| side), asked) {
            continue;
        }

        // From where the line comes to this side.
        let count = contour.len();
        let on = |index: usize| contour[index % count].0 < own;
        let first = (0..count).find(|index| on(*index) && !on(index + count - 1)).unwrap_or(0);
        let mut run: Contour = vec![];
        for index in first..first + count {
            if on(index) {
                run.push(contour[index % count].1);
            } else if !run.is_empty() {
                found.push(std::mem::take(&mut run));
            }
        }

        if !run.is_empty() {
            found.push(run);
        }
    }

    Some(if asked.distance < 0.0 { found.iter().map(backwards).collect() } else { found })
}

/// More than nothing for a contour that has its area on its right, where y points down.
fn area(contour: &Contour) -> f64 {
    contour.iter().map(|side| side.curve.signed_area()).sum()
}

fn backwards(line: &Contour) -> Contour {
    line.iter().rev().map(|side| side.part(1.0, 0.0)).collect()
}

/// The line at the distance to the left of the closed line `contour`, through whatever is in its way.
fn led_around(contour: &Contour, asked: &Asked) -> Contour {
    let mut legs = legs(contour, true, asked.tolerance);
    // A line that does not cross itself turns around once.
    even_out(&mut legs, TAU * area(contour).signum());
    let mut rough = Rough::new(asked);
    legs.iter().for_each(|leg| rough.go(leg));
    rough.closed()
}

/// The line at the distance around `line`, and how many of its sides come first and are to the left of it; none for a line
/// without a length.
fn both_sides(line: &Contour, asked: &Asked) -> Option<(Contour, usize)> {
    let mut there = legs(line, false, asked.tolerance);
    let count = there.len();
    there.last_mut()?.turn = PI;
    let mut back: Vec<Leg> = there.iter().rev().map(|leg| Leg { side: leg.side.part(1.0, 0.0), turn: PI }).collect();
    for (leg, turn) in back.iter_mut().zip(there.iter().rev().skip(1).map(|leg| leg.turn)) {
        leg.turn = -turn;
    }

    let mut rough = Rough::new(asked);
    let mut own = 0;
    for (index, leg) in there.iter().chain(&back).enumerate() {
        rough.go_beside(&leg.side);
        if index + 1 == count {
            own = rough.sides.len();
        }

        // The ends are round, whatever its corners are.
        if (index + 1) % count == 0 { rough.go_round(leg.side.curve.p3, PI) } else { rough.turn(leg) }
    }

    Some((rough.closed(), own))
}

/// A part of a line without a sudden turn on its way, and how far the line turns to the right after it.
struct Leg {
    side: Side,
    turn: f64,
}

/// `line` cut where it turns around in less space than can be seen, without parts that take up no more.
fn legs(line: &Contour, closed: bool, tolerance: f64) -> Vec<Leg> {
    let mut legs: Vec<Leg> = vec![];
    // Whether the line comes to each of them over such a place.
    let mut over: Vec<bool> = vec![];
    for side in line {
        for (index, part) in without_tips(&with_ways(side), tolerance).iter().map(with_ways).enumerate() {
            let near = legs.last().is_some_and(|last| (part.curve.p3 - last.side.curve.p3).hypot() <= tolerance / 8.0);
            if part.length() > 0.0 && !(near && part.length() <= tolerance / 4.0) {
                over.push(index > 0);
                legs.push(Leg { side: part, turn: 0.0 });
            }
        }
    }

    let count = legs.len();
    for index in 0..if closed { count } else { count.saturating_sub(1) } {
        let next = (index + 1) % count;
        legs[index].turn = turn_between(&legs[index].side, &legs[next].side, over[next]);
    }

    legs
}

/// `side` with its control points on its ends where they lie so close to them that their direction says nothing.
fn with_ways(side: &Side) -> Side {
    let CubicBez { p0, p1, p2, p3 } = side.curve;
    let least = side.length() * 1e-6;
    let on = |point: Point| [p0, p3].into_iter().find(|end| (point - *end).hypot() <= least).unwrap_or(point);
    Side { curve: CubicBez::new(p0, on(p1), on(p2), p3), ..*side }
}

/// The parts of `side` between places where it turns around suddenly. Where that takes no room that can be seen it may
/// as well go round a loop, and is left out for the corner that it seems to be.
fn without_tips(side: &Side, tolerance: f64) -> Vec<Side> {
    if side.straight {
        return vec![*side];
    }

    let CubicBez { p0, p1, p2, p3 } = side.curve;
    let [start, middle, end] = [(p1 - p0) * 3.0, (p2 - p1) * 3.0, (p3 - p2) * 3.0];
    // How fast it goes at `t` is `start + t * rise + t * t * bend`, which is the least where it turns the most.
    let (rise, bend) = ((middle - start) * 2.0, start - middle * 2.0 + end);
    let slowest = solve_cubic(start.dot(rise), rise.hypot2() + 2.0 * start.dot(bend), 3.0 * rise.dot(bend), 2.0 * bend.hypot2());
    let mut slowest: SmallVec<[f64; 3]> = slowest.into_iter().filter(|t| (1e-6..1.0 - 1e-6).contains(t)).collect();
    slowest.sort_by(f64::total_cmp);
    let mut from = 0.0;
    let mut parts = vec![];
    for t in slowest {
        let speed = (start + rise * t + bend * t * t).hypot();
        let gain = (rise + bend * 2.0 * t).hypot();
        // Most of the turn takes as long as the speed takes to double, and is over after a few times that.
        let lasts = speed / gain;
        if t <= from || lasts > SUDDEN {
            continue;
        }

        let unseen = gain * (4.0 * lasts).powi(2) <= tolerance / 4.0;
        let (before, after) = if unseen { (t - 4.0 * lasts, t + 4.0 * lasts) } else { (t, t) };
        if before > from {
            parts.push(side.part(from, before));
        }

        from = after.min(1.0);
    }

    if from < 1.0 {
        parts.push(side.part(from, 1.0));
    }

    parts
}

/// A share of a curve in which it turns around too suddenly to be followed in one go.
const SUDDEN: f64 = 0.05;

/// How far a line turns to the right from the end of `side` to the start of `next`, `over` a place that is left out or not.
fn turn_between(side: &Side, next: &Side, over: bool) -> f64 {
    let turn = angle(-leaving(&side.part(1.0, 0.0)), leaving(next));
    if turn.abs() < if over { FRAC_PI_2 } else { PI - 1e-3 } {
        return turn;
    }

    // There and back again: around the end if what comes back is on the right.
    let [before, corner, after] = [side.point(0.95), next.curve.p0, next.point(0.05)];
    let right = (corner - before).cross(after - before);
    if right * turn < 0.0 { turn - TAU * turn.signum() } else { turn }
}

/// Corrects the turns of a closed line that may as well go the other way, so that all of it turns by `whole`.
fn even_out(legs: &mut [Leg], whole: f64) {
    let all: f64 = legs.iter().map(|leg| turn_along(&leg.side) + leg.turn).sum();
    let mut left = ((whole - all) / TAU).round();
    while left != 0.0 {
        let way = left.signum();
        // Those of more than a half turn are such already.
        let off = |leg: &&mut Leg| PI - leg.turn.abs();
        let Some(leg) = legs.iter_mut().filter(|leg| leg.turn * way < 0.0).min_by(|a, b| off(a).total_cmp(&off(b))) else { return };
        leg.turn += TAU * way;
        left -= way;
    }
}

/// How far `side` turns to the right on its way.
fn turn_along(side: &Side) -> f64 {
    if side.straight {
        return 0.0;
    }

    let CubicBez { p0, p1, p2, p3 } = side.curve;
    let mut parts = vec![([p1 - p0, p2 - p1, p3 - p2], 0)];
    let mut whole = 0.0;
    while let Some(([a, b, c], depth)) = parts.pop() {
        // It is between these ways that it turns, unless they are all around.
        let ways: SmallVec<[Vec2; 3]> = [a, b, c].into_iter().filter(|way| way.hypot2() > 0.0).collect();
        let turn: f64 = ways.windows(2).map(|pair| angle(pair[0], pair[1])).sum();
        if turn.abs() < PI || depth > 40 {
            whole += turn;
        } else {
            let [d, e] = [a.lerp(b, 0.5), b.lerp(c, 0.5)];
            let middle = d.lerp(e, 0.5);
            parts.extend([([a, d, middle], depth + 1), ([middle, e, c], depth + 1)]);
        }
    }

    whole
}

/// How far it is to the right from the way `a` to the way `b`.
fn angle(a: Vec2, b: Vec2) -> f64 {
    a.cross(b).atan2(a.dot(b))
}

/// The way `side` leaves its start.
fn leaving(side: &Side) -> Vec2 {
    let CubicBez { p0, p1, p2, p3 } = side.curve;
    [p1 - p0, p2 - p0].into_iter().find(|way| way.hypot2() > 0.0).unwrap_or(p3 - p0)
}

/// A line being led beside another one.
struct Rough<'a> {
    asked: &'a Asked,
    sides: Contour,
}

impl<'a> Rough<'a> {
    fn new(asked: &'a Asked) -> Self {
        Rough { asked, sides: vec![] }
    }

    /// Goes on beside `side`.
    fn go_beside(&mut self, side: &Side) {
        if side.straight {
            let way = side.curve.p3 - side.curve.p0;
            let by = way / way.hypot() * self.asked.distance;
            let by = Vec2::new(by.y, -by.x);
            self.push(Side::line(side.curve.p0 + by, side.curve.p3 + by));
            return;
        }

        let mut path = BezPath::new();
        offset_cubic(side.curve, -self.asked.distance, self.asked.tolerance, &mut path);
        let mut from = Point::ZERO;
        for element in path {
            match element {
                PathEl::MoveTo(to) => from = to,
                PathEl::CurveTo(a, b, to) => {
                    self.push(Side { curve: CubicBez::new(from, a, b, to), straight: false });
                    from = to;
                }
                // Parallel curves have no other parts.
                _ => {}
            }
        }
    }

    /// Goes along `leg` and round the corner after it, or across that if it is on the other side.
    fn go(&mut self, leg: &Leg) {
        self.go_beside(&leg.side);
        self.turn(leg);
    }

    fn turn(&mut self, Leg { side, turn }: &Leg) {
        if turn * self.asked.distance <= 0.0 {
            return;
        }

        let corner = side.curve.p3;
        let reach = 1.0 / (turn / 2.0).cos();
        if !self.asked.pointed || turn.abs() >= PI || reach > LONGEST {
            self.go_round(corner, *turn);
        } else if let Some(from) = self.sides.last().map(|side| side.curve.p3)
            && (reach - 1.0) * self.asked.distance.abs() > self.near()
        {
            // The two sides go straight on until they meet.
            let out = from - corner;
            self.straight_to(corner + out + Vec2::new(-out.y, out.x) * (turn / 2.0).tan());
        }
    }

    /// Goes round `corner`, `turn` to the right.
    fn go_round(&mut self, corner: Point, turn: f64) {
        let Some(from) = self.sides.last().map(|side| side.curve.p3) else { return };
        let out = from - corner;
        // Too little to be seen; what comes next is led to straight.
        if turn.abs() < 1.0 && out.hypot() * (1.0 - (turn / 2.0).cos()) <= self.near() {
            return;
        }

        let turned = |angle: f64| corner + Vec2::from_angle(angle).rotate_scale(out);
        let count = (turn.abs() / FRAC_PI_2 - 1e-9).ceil().max(1.0);
        let step = turn / count;
        let pull = 4.0 / 3.0 * (step / 4.0).tan();
        for index in 0..count as u32 {
            let [a, b] = [turned(f64::from(index) * step), turned(f64::from(index + 1) * step)];
            let [out, into] = [a - corner, b - corner];
            let curve = CubicBez::new(a, a + Vec2::new(-out.y, out.x) * pull, b - Vec2::new(-into.y, into.x) * pull, b);
            self.push(Side { curve, straight: false });
        }
    }

    fn straight_to(&mut self, to: Point) {
        if let Some(from) = self.sides.last().map(|side| side.curve.p3) {
            self.push(Side::line(from, to));
        }
    }

    /// Adds `side`, after a straight one to where it starts if need be.
    fn push(&mut self, side: Side) {
        if side.length() == 0.0 {
            return;
        }

        let near = self.near();
        if let Some(last) = self.sides.last_mut() {
            let (from, to) = (last.curve.p3, side.curve.p0);
            if (to - from).hypot() <= near {
                *last = last.between(last.curve.p0, to);
            } else {
                self.sides.push(Side::line(from, to));
            }
        }

        self.sides.push(side);
    }

    /// The whole line, back at its start.
    fn closed(mut self) -> Contour {
        let near = self.near();
        if let [first, .., last] = self.sides.as_mut_slice() {
            let (from, to) = (last.curve.p3, first.curve.p0);
            if (to - from).hypot() <= near {
                *last = last.between(last.curve.p0, to);
            } else {
                self.sides.push(Side::line(from, to));
            }
        }

        self.sides
    }

    /// How far apart parts of the line may be to meet all the same.
    fn near(&self) -> f64 {
        self.asked.tolerance / 4.0
    }
}

/// How many times the distance a pointed corner may stand out; it becomes an arc beyond that.
const LONGEST: f64 = 4.0;
