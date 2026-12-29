//! Leaves points out of a line and puts one curve in place of the several between two that stay, as long as the line
//! goes nearly where it went.

use std::f64::consts::PI;

use kurbo::{CubicBez, ParamCurve, ParamCurveDeriv, Point, Vec2};
use rustc_hash::FxHashMap;

use crate::curves::{Frame, Side};

/// A point that stays, by its index, and what leads on from it to the next one that does.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stay {
    pub index: usize,
    /// The line has no sharp bend here, so that it may go through without any.
    pub soft: bool,
    pub leads: Leads,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Leads {
    /// The curve that was there, or nothing after the last point of an open line.
    Same,
    /// A straight line in place of straight lines.
    Straight,
    /// A curve in place of several, with these control points.
    Curve(Point, Point),
}

/// The points of a line that stay, at least two and in order, so that it goes no farther than `tolerance` from where it
/// went, with as few of them as are found. `sides` are its curves, from each point to the next, and `fixed` says for
/// every point whether it has to stay; so do both ends of an open line and every bend of more than a sixth of a half
/// turn. A point that stays keeps its place and, unless it bends a little, the way that the line goes through it.
pub fn thin(sides: &[Side], closed: bool, fixed: &[bool], tolerance: f64) -> Vec<Stay> {
    let count = sides.len();
    let same = |index: usize| Stay { index, soft: false, leads: Leads::Same };
    let points = sides.iter().flat_map(|Side { curve, .. }| [curve.p0, curve.p1, curve.p2, curve.p3]);
    let frame = match Frame::around(points) {
        Some(frame) if count > 1 && tolerance > 0.0 => frame,
        _ => return (0..fixed.len()).map(same).collect(),
    };
    let sides: Vec<Side> = sides.iter().map(|side| side.map(|point| frame.place(point))).collect();
    let mut line = Line::new(&sides, closed, tolerance * frame.scale());
    let mut stops: Vec<usize> = (0..fixed.len()).filter(|index| fixed[*index] || !line.soft[*index]).collect();
    let mut way = match (closed, stops.first().copied()) {
        (false, _) | (true, Some(_)) => {
            if closed {
                stops.push(stops[0] + count);
            }

            let mut way = vec![stops[0]];
            for pair in stops.windows(2) {
                way.extend(line.section(pair[0], pair[1]).into_iter().skip(1));
            }

            way
        }
        // Without a point to begin at, a few near the first are tried.
        (true, None) => {
            let reach = line.reach(0, count);
            let step = reach.div_ceil(STARTS);
            let ways: Vec<Vec<usize>> = (0..reach).step_by(step).map(|start| line.section(start, start + count)).collect();
            let worst = |way: &Vec<usize>, line: &mut Line| line.worst(way);
            let mut best = (usize::MAX, f64::INFINITY, vec![]);
            for way in ways {
                let off = worst(&way, &mut line);
                if (way.len(), off) < (best.0, best.1) {
                    best = (way.len(), off, way);
                }
            }

            best.2
        }
    };
    let leads: Vec<Leads> = way
        .windows(2)
        .map(|pair| match line.fitted(pair[0], pair[1]) {
            Some(Fit { curve: Some((out, into)), .. }) => Leads::Curve(frame.restore(out), frame.restore(into)),
            Some(Fit { straight: true, .. }) => Leads::Straight,
            _ => Leads::Same,
        })
        .collect();
    if closed {
        way.pop();
    }

    let mut stays: Vec<Stay> = way
        .iter()
        .enumerate()
        .map(|(place, index)| Stay {
            index: index % fixed.len(),
            soft: line.soft[index % fixed.len()],
            leads: leads.get(place).copied().unwrap_or(Leads::Same),
        })
        .collect();
    // From the first point on, wherever the search began.
    stays.sort_by_key(|stay| stay.index);
    stays
}

/// One curve in place of others: its control points, or none where the one that was there stays or a straight line does,
/// and how far it goes beside them.
#[derive(Clone, Copy)]
struct Fit {
    curve: Option<(Point, Point)>,
    straight: bool,
    off: f64,
}

/// A line in the size of a [`Frame`]. Places on it are the indices of its points, which on a closed one go on to twice
/// their number, so that a stretch may run over its start.
struct Line {
    count: usize,
    closed: bool,
    tolerance: f64,
    /// Points along the line, and where in them each of its own points is.
    along: Vec<Point>,
    places: Vec<usize>,
    straight: Vec<bool>,
    /// How long the handles of each side are.
    handles: Vec<(f64, f64)>,
    soft: Vec<bool>,
    /// The ways the line arrives at each of its points and leaves it, one and the same where it is soft.
    ways: Vec<(Vec2, Vec2)>,
    known: FxHashMap<(usize, usize), Option<Fit>>,
}

impl Line {
    fn new(sides: &[Side], closed: bool, tolerance: f64) -> Self {
        let count = sides.len();
        let mut along = vec![sides[0].curve.p0];
        let mut places = vec![0];
        let mut straight = vec![];
        for index in 0..if closed { 2 * count } else { count } {
            let side = &sides[index % count];
            let steps = steps_of(side, tolerance);
            along.extend((1..=steps).map(|step| side.point(step as f64 / steps as f64)));
            places.push(along.len() - 1);
            straight.push(side.straight);
        }

        let handles = sides.iter().map(|Side { curve, .. }| ((curve.p1 - curve.p0).hypot(), (curve.p3 - curve.p2).hypot())).collect();
        let mut line = Line { handles, count, closed, tolerance, along, places, straight, soft: vec![], ways: vec![], known: FxHashMap::default() };
        for index in 0..if closed { count } else { count + 1 } {
            let before = (closed || index > 0).then(|| &sides[(index + count - 1) % count]);
            let after = (closed || index < count).then(|| &sides[index % count]);
            let (soft, ways) = match (before, after) {
                (Some(before), Some(after)) => line.through(if index == 0 { count } else { index }, before, after),
                (before, after) => {
                    let way = after.map(leaving).or(before.map(|before| -leaving(&reversed(before)))).unwrap_or(Vec2::ZERO);
                    (false, (way, way))
                }
            };
            line.soft.push(soft);
            line.ways.push(ways);
        }

        line
    }

    /// Whether the line goes through the point at `index`, between two of its sides, without a corner, and the ways it
    /// arrives there and leaves.
    fn through(&self, index: usize, before: &Side, after: &Side) -> (bool, (Vec2, Vec2)) {
        let ways = (-leaving(&reversed(before)), leaving(after));
        let bend = |(a, b): (Vec2, Vec2)| a.cross(b).atan2(a.dot(b)).abs();
        if bend(ways) <= EVEN {
            return (true, ways);
        }

        // What a line that shakes does from one point to the next says little of its way, and places far off lie behind
        // the next bend. A corner is one looked at from any distance, and the way is best seen where the bend is least.
        let place = self.places[index];
        let seen = (-LOOKS_AWAY..=LOOKS_AWAY).filter_map(|times| {
            let away = |side: &Side| {
                let far = self.tolerance * f64::from(times).exp2();
                if side.straight { side.length().max(far) } else { far }
            };
            let (a, b) = (away(before), away(after));
            let far = ((self.along[place] - self.before(place, a)).normalize(), (self.after(place, b) - self.along[place]).normalize());
            // The way of a circle through the three: it leans to the nearer one.
            let middle = (far.0 * b + far.1 * a).normalize();
            (middle.is_finite()).then(|| (bend(far), middle))
        });
        match seen.min_by(|one, other| one.0.total_cmp(&other.0)) {
            Some((least, middle)) if least.min(bend(ways)) <= SHARP => (true, (middle, middle)),
            _ => (false, ways),
        }
    }

    /// The point `length` along the line before the one at `place`, or where the line starts.
    fn before(&self, place: usize, length: f64) -> Point {
        walked(self.along[..=place].iter().rev(), length)
    }

    fn after(&self, place: usize, length: f64) -> Point {
        walked(self.along[place..].iter(), length)
    }

    /// The points that stay from `from` to `to`, both of them among them.
    fn section(&mut self, from: usize, to: usize) -> Vec<usize> {
        let mut way = vec![from];
        let mut at = from;
        while at < to {
            let reach = self.reach(at, to);
            // The farthest point is not always the best one to go on from.
            let mut best = (reach, reach);
            if reach < to {
                for next in (at + 1).max(reach.saturating_sub(LOOKS))..reach {
                    if self.fitted(at, next).is_some() {
                        let then = self.reach(next, to);
                        if then > self.reach(best.1, to).max(best.0) {
                            best = (then, next);
                        }
                    }
                }
            }

            at = best.1;
            way.push(at);
        }

        self.settle(&mut way);
        way
    }

    /// Leaves out what is not needed after all, and moves the points between to where the line fits best.
    fn settle(&mut self, way: &mut Vec<usize>) {
        for _ in 0..ROUNDS {
            let mut place = 1;
            while place + 1 < way.len() {
                let (before, at, after) = (way[place - 1], way[place], way[place + 1]);
                if self.fitted(before, after).is_some() {
                    way.remove(place);
                    continue;
                }

                let step = (after - before).div_ceil(STARTS);
                let mut best = (self.worst(&[before, at, after]), at);
                for other in (before + 1..after).step_by(step) {
                    let off = self.worst(&[before, other, after]);
                    if off < best.0 {
                        best = (off, other);
                    }
                }

                way[place] = best.1;
                place += 1;
            }
        }
    }

    /// How far the curves between the points of `way` go off at most; without end where there is none.
    fn worst(&mut self, way: &[usize]) -> f64 {
        way.windows(2).map(|pair| self.fitted(pair[0], pair[1]).map_or(f64::INFINITY, |fit| fit.off)).fold(0.0, f64::max)
    }

    /// The farthest point up to `limit` that one curve leads to from `from`, by doubling the way and then halving.
    fn reach(&mut self, from: usize, limit: usize) -> usize {
        let mut good = from + 1;
        let mut step = 1;
        let mut bad = loop {
            if good >= limit {
                return limit;
            }

            let next = (good + step).min(limit);
            if self.fitted(from, next).is_none() {
                break next;
            }

            good = next;
            step *= 2;
        };
        while bad - good > 1 {
            let middle = (good + bad) / 2;
            if self.fitted(from, middle).is_some() {
                good = middle;
            } else {
                bad = middle;
            }
        }

        good
    }

    /// One curve from point `from` to point `to`, if there is one that goes where the line does.
    fn fitted(&mut self, from: usize, to: usize) -> Option<Fit> {
        if to == from + 1 {
            return Some(Fit { curve: None, straight: false, off: 0.0 });
        }

        // A closed line has two points at least.
        if self.closed && to - from >= self.count {
            return None;
        }

        let key = if self.closed && from >= self.count { (from - self.count, to - self.count) } else { (from, to) };
        if let Some(known) = self.known.get(&key) {
            return *known;
        }

        let found = self.fit(key.0, key.1);
        self.known.insert(key, found);
        found
    }

    fn fit(&self, from: usize, to: usize) -> Option<Fit> {
        let points = &self.along[self.places[from]..=self.places[to]];
        let [start, end] = [points[0], points[points.len() - 1]];
        if self.straight[from..to].iter().all(|straight| *straight) && end != start {
            let along = (end - start).normalize();
            let off = points.iter().map(|point| along.cross(*point - start).abs()).fold(0.0, f64::max);
            let onward = points.windows(2).all(|pair| (pair[1] - pair[0]).dot(along) >= 0.0);
            if onward && off <= NOTHING {
                return Some(Fit { curve: None, straight: true, off });
            }
        }

        let (out, into) = (self.ways[from % self.ways.len()].1, -self.ways[to % self.ways.len()].0);
        // Where several curves are parts of one, their handles say how long each part is; for others the way does.
        let own = self.parted(from, to).and_then(|shares| self.pulled_to(points, &shares, out, into, 2));
        own.or_else(|| self.pulled_to(points, &shares(points), out, into, TRIES))
    }

    /// The best curve that comes from bringing it nearer to `points` up to `tries` times, `shares` being where on it they
    /// are to begin with.
    fn pulled_to(&self, points: &[Point], shares: &[f64], out: Vec2, into: Vec2, tries: usize) -> Option<Fit> {
        // A few of many points say as much about one curve.
        let every = points.len().div_ceil(ENOUGH);
        let some = |index: &usize| index.is_multiple_of(every) || *index == points.len() - 1;
        let few: Vec<Point> = (0..points.len()).filter(some).map(|index| points[index]).collect();
        let mut own: Vec<f64> = (0..points.len()).filter(some).map(|index| shares[index]).collect();
        let mut best: Option<(f64, CubicBez, Vec<f64>)> = None;
        let mut last = f64::INFINITY;
        for round in 0..tries {
            let curve = pulled(&few, &own, out, into)?;
            nearer(&curve, &few, &mut own);
            let off = few.iter().zip(&own).map(|(point, t)| (curve.eval(*t) - *point).hypot()).fold(0.0, f64::max);
            if off <= self.tolerance && best.as_ref().is_none_or(|best| off < best.0) {
                best = Some((off, curve, own.clone()));
            }

            // It comes nearer by ever less.
            if (off > last * 0.98 && (best.is_some() || round > 8)) || (round > 3 && off > 4.0 * self.tolerance) {
                break;
            }

            last = off;
        }

        // All of them have the last word.
        let (_, curve, own) = best?;
        let mut all: Vec<f64> = (0..points.len())
            .map(|index| {
                let place = index / every;
                let (from, to) = (place * every, ((place + 1) * every).min(points.len() - 1));
                let next = own[(place + 1).min(own.len() - 1)];
                if to > from { own[place] + (next - own[place]) * (index - from) as f64 / (to - from) as f64 } else { own[place] }
            })
            .collect();
        nearer(&curve, points, &mut all);
        nearer(&curve, points, &mut all);
        let off = beside(&curve, points, &all);
        (off <= self.tolerance).then_some(Fit { curve: Some((curve.p1, curve.p2)), straight: false, off })
    }

    /// Where the points from `from` to `to` are on one curve that was cut into these: at a cut the handles on both sides
    /// are as long to each other as the parts.
    fn parted(&self, from: usize, to: usize) -> Option<Vec<f64>> {
        let mut length = 1.0;
        let mut whole = 0.0;
        let mut shares = vec![0.0];
        for index in from..to {
            let (before, after) = self.handles[index % self.handles.len()];
            let steps = self.places[index + 1] - self.places[index];
            shares.extend((1..=steps).map(|step| whole + length * step as f64 / steps as f64));
            whole += length;
            if index + 1 < to {
                let next = self.handles[(index + 1) % self.handles.len()].0;
                length *= next / after;
            }

            if !(before > 0.0 && after > 0.0 && length.is_finite() && length > 0.0) {
                return None;
            }
        }

        for share in &mut shares {
            *share /= whole;
        }

        Some(shares)
    }
}

/// The point `length` along the way through `points`, or its end.
fn walked<'a>(mut points: impl Iterator<Item = &'a Point>, length: f64) -> Point {
    let Some(mut from) = points.next() else {
        return Point::ZERO;
    };

    let mut left = length;
    for to in points {
        let step = (*to - *from).hypot();
        if step >= left && step > 0.0 {
            return from.lerp(*to, left / step);
        }

        left -= step;
        from = to;
    }

    *from
}

/// How many straight lines stand for `side`, so that they lie within a small part of `tolerance` of it.
fn steps_of(side: &Side, tolerance: f64) -> usize {
    let CubicBez { p0, p1, p2, p3 } = side.curve;
    if side.straight {
        return 3;
    }

    let bend = ((p0 - p1) - (p1 - p2)).hypot().max(((p1 - p2) - (p2 - p3)).hypot());
    ((bend * 0.75 / (tolerance * 0.05)).sqrt().ceil() as usize).clamp(4, 32)
}

/// How far along the way through `points` each of them lies, from 0 to 1.
fn shares(points: &[Point]) -> Vec<f64> {
    let mut length = 0.0;
    let mut lengths = vec![0.0];
    for pair in points.windows(2) {
        length += (pair[1] - pair[0]).hypot();
        lengths.push(length);
    }

    lengths.iter().map(|own| own / length.max(f64::MIN_POSITIVE)).collect()
}

/// The curve that goes nearest to `points` where they are at `shares` of it. It leaves the first along `out` and comes to
/// the last from along `into`. None where it would have to go backwards.
fn pulled(points: &[Point], shares: &[f64], out: Vec2, into: Vec2) -> Option<CubicBez> {
    let [start, end] = [points[0], points[points.len() - 1]];
    let [mut aa, mut ab, mut bb, mut ax, mut bx] = [0.0; 5];
    for (point, t) in points.iter().zip(shares) {
        let s = 1.0 - t;
        let [near, a, b, far] = [s * s * s, 3.0 * s * s * t, 3.0 * s * t * t, t * t * t];
        let rest = *point - (start.to_vec2() * (near + a) + end.to_vec2() * (b + far)).to_point();
        aa += a * a;
        ab += a * b * out.dot(into);
        bb += b * b;
        ax += a * out.dot(rest);
        bx += b * into.dot(rest);
    }

    let turn = aa * bb - ab * ab;
    let (pull, push) = ((ax * bb - bx * ab) / turn, (aa * bx - ab * ax) / turn);
    let least = (end - start).hypot() * 1e-6;
    (pull > least && push > least).then(|| CubicBez::new(start, start + out * pull, end + into * push, end))
}

/// Moves `shares` by a step of Newton's method to where `curve` is nearer to `points`.
fn nearer(curve: &CubicBez, points: &[Point], shares: &mut [f64]) {
    let along = curve.deriv();
    let bend = along.deriv();
    for (point, t) in points.iter().zip(shares.iter_mut()) {
        let off = curve.eval(*t) - *point;
        let slope = along.eval(*t).to_vec2();
        let steep = slope.hypot2() + off.dot(bend.eval(*t).to_vec2());
        if steep > 0.0 {
            *t = (*t - off.dot(slope) / steep).clamp(0.0, 1.0);
        }
    }
}

/// How far `curve` and the way through `points` go apart, looked at from both; without end where the curve turns back.
fn beside(curve: &CubicBez, points: &[Point], shares: &[f64]) -> f64 {
    let mut most: f64 = 0.0;
    for (pair, t) in points.windows(2).zip(shares.windows(2)) {
        if t[1] < t[0] {
            return f64::INFINITY;
        }

        let middle = curve.eval((t[0] + t[1]) / 2.0);
        let way = pair[1] - pair[0];
        let share = ((middle - pair[0]).dot(way) / way.hypot2().max(f64::MIN_POSITIVE)).clamp(0.0, 1.0);
        most = most.max((curve.eval(t[1]) - pair[1]).hypot()).max((middle - pair[0].lerp(pair[1], share)).hypot());
    }

    most
}

/// The way `side` leaves its start, a unit vector.
fn leaving(side: &Side) -> Vec2 {
    let CubicBez { p0, p1, p2, p3 } = side.curve;
    [p1 - p0, p2 - p0, p3 - p0].into_iter().find(|way| way.hypot() > 1e-9).map_or(Vec2::ZERO, Vec2::normalize)
}

fn reversed(side: &Side) -> Side {
    let CubicBez { p0, p1, p2, p3 } = side.curve;
    Side { curve: CubicBez::new(p3, p2, p1, p0), ..*side }
}

/// The turn, in radians, from which on a bend is a corner that stays.
const SHARP: f64 = PI / 6.0;
/// The turn, in radians, under which there is no bend.
const EVEN: f64 = 1e-3;
/// How often the tolerance is halved and doubled for the distances that a bend is looked at from.
const LOOKS_AWAY: i32 = 3;
/// How far beside a straight line points may lie to be on it, in the size of a [`Frame`].
const NOTHING: f64 = 1e-4;
/// How many points before the farthest one are tried as well.
const LOOKS: usize = 4;
/// How many places a point is tried at, where any will do.
const STARTS: usize = 8;
/// How often the points between are moved.
const ROUNDS: usize = 2;
/// How many points are enough to bring a curve nearer to.
const ENOUGH: usize = 40;
/// How often a curve is brought nearer to what it stands for.
const TRIES: usize = 24;
