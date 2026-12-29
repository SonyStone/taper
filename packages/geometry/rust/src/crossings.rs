//! Finds where curves cross.

use kurbo::{CubicBez, ParamCurve, ParamCurveDeriv, Point, Rect, Vec2};
use smallvec::SmallVec;

use crate::curves::{Frame, Side};

/// Where two curves meet: how far along each of them, from 0 to 1. A curve that crosses itself is both of them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Crossing {
    pub one: usize,
    pub at: f64,
    pub other: usize,
    pub there: f64,
}

/// Where `curves` cross each other and themselves, `one` never after `other`. Curves count as touching within a billionth
/// of the size of all, and their points are finite. Those that lie on each other
/// meet where that begins and ends. A curve does not meet itself at its two ends.
pub fn among(curves: &[CubicBez]) -> Vec<Crossing> {
    let curves = framed(curves);
    let mut found = vec![];
    for (one, curve) in curves.iter().enumerate() {
        if let Some((at, there)) = curve.crosses_itself() {
            found.push(Crossing { one, at, other: one, there });
        }
    }

    // From left to right, with those that the one before may still reach.
    let mut order: Vec<usize> = (0..curves.len()).collect();
    order.sort_by(|a, b| curves[*a].bounds.x0.total_cmp(&curves[*b].bounds.x0));
    let mut near: Vec<usize> = vec![];
    for index in order {
        let left = curves[index].bounds.x0;
        near.retain(|other| curves[*other].bounds.x1 + CLOSE >= left);
        for other in &near {
            let (one, other) = (index.min(*other), index.max(*other));
            found.extend(meet(&curves[one], &curves[other]).into_iter().map(|(at, there)| Crossing { one, at, other, there }));
        }

        near.push(index);
    }

    found
}

/// Where the first of `curves` crosses the others.
pub fn with_first(curves: &[CubicBez]) -> Vec<Crossing> {
    let curves = framed(curves);
    let Some((first, others)) = curves.split_first() else {
        return vec![];
    };

    others
        .iter()
        .enumerate()
        .flat_map(|(index, curve)| meet(first, curve).into_iter().map(move |(at, there)| Crossing { one: 0, at, other: index + 1, there }))
        .collect()
}

/// How near to each other curves count as touching, in the size of a [`Frame`].
const CLOSE: f64 = 1e-6;
/// Parts this small are not cut further: curves that touch are near each other for about that long.
const LEAST: f64 = 1e-3;

fn framed(curves: &[CubicBez]) -> Vec<Arc> {
    let frame = Frame::around(curves.iter().flat_map(|curve| [curve.p0, curve.p1, curve.p2, curve.p3]));
    // Without one they are all a single point, and nothing crosses.
    frame.map_or_else(Vec::new, |frame| {
        let place = |curve: &CubicBez| Side { curve: *curve, straight: false }.map(|point| frame.place(point)).curve;
        curves.iter().map(|curve| Arc::new(place(curve), 0.0, 1.0)).collect()
    })
}

/// A part of a curve, `from` one place of it `to` another, with the box of its control points.
#[derive(Clone, Copy, Debug)]
struct Arc {
    curve: CubicBez,
    from: f64,
    to: f64,
    bounds: Rect,
}

impl Arc {
    fn new(curve: CubicBez, from: f64, to: f64) -> Self {
        let bounds = Rect::from_points(curve.p0, curve.p3).union_pt(curve.p1).union_pt(curve.p2);
        Arc { curve, from, to, bounds }
    }

    fn halves(&self) -> [Arc; 2] {
        let (first, second) = self.curve.subdivide();
        let middle = (self.from + self.to) / 2.0;
        [Arc::new(first, self.from, middle), Arc::new(second, middle, self.to)]
    }

    /// Where the curve is nearest to `point`, and the square of how far that is.
    fn nearest(&self, point: Point) -> (f64, f64) {
        Side { curve: self.curve, straight: false }.nearest(point)
    }

    fn size(&self) -> f64 {
        self.bounds.width().max(self.bounds.height())
    }

    fn points(&self) -> [Point; 4] {
        let CubicBez { p0, p1, p2, p3 } = self.curve;
        [p0, p1, p2, p3]
    }

    /// Between which distances from its chord the part lies, to the left of it positive; none without a chord.
    fn band(&self) -> Option<(Vec2, f64, f64)> {
        let chord = self.curve.p3 - self.curve.p0;
        let length = chord.hypot();
        if length < CLOSE {
            return None;
        }

        let across = Vec2::new(-chord.y, chord.x) / length;
        let [a, b] = [self.curve.p1, self.curve.p2].map(|point| across.dot(point - self.curve.p0));
        Some((across, a.min(b).min(0.0), a.max(b).max(0.0)))
    }

    /// Whether `other` lies to one side of this part.
    fn misses(&self, other: &Arc) -> bool {
        self.band().is_some_and(|(across, low, high)| {
            let distances = other.points().map(|point| across.dot(point - self.curve.p0));
            distances.iter().all(|distance| *distance > high + CLOSE) || distances.iter().all(|distance| *distance < low - CLOSE)
        })
    }

    /// Whether no line along this part is parallel to one along `other`, so that the two cross once at most.
    fn turns_from(&self, other: &Arc) -> bool {
        let legs =
            |arc: &Arc| -> SmallVec<[Vec2; 3]> { arc.points().windows(2).map(|pair| pair[1] - pair[0]).filter(|leg| leg.hypot2() > 0.0).collect() };
        let (own, others) = (legs(self), legs(other));
        let mut turns = own.iter().flat_map(|a| others.iter().map(|b| a.cross(*b)));
        let Some(first) = turns.next() else {
            return false;
        };

        first != 0.0 && turns.all(|turn| turn * first > 0.0)
    }

    /// The two places where the curve is in one point, other than its ends.
    fn crosses_itself(&self) -> Option<(f64, f64)> {
        let CubicBez { p0, p1, p2, p3 } = self.curve;
        let (a, b, c) = ((p3 - p0) - 3.0 * (p2 - p1), 3.0 * ((p2 - p1) - (p1 - p0)), 3.0 * (p1 - p0));
        // With `sum` and `product` of the two places: a (sum² - product) + b sum + c = 0.
        let turn = b.cross(a);
        if turn == 0.0 {
            return None;
        }

        let sum = -c.cross(a) / turn;
        let product = sum * sum + (b.dot(a) * sum + c.dot(a)) / a.hypot2();
        let apart = sum * sum - 4.0 * product;
        if apart.is_nan() || apart <= 0.0 {
            return None;
        }

        // An end of the curve may lie on it, a rounding beyond it.
        let [low, high] = [-1.0, 1.0].map(|side| (sum + side * apart.sqrt()) / 2.0);
        let within = low >= -1e-9 && high <= 1.0 + 1e-9 && !(low < 1e-9 && high > 1.0 - 1e-9);
        within.then_some((low.max(0.0), high.min(1.0)))
    }
}

/// Where two curves meet, along the first and along the second.
fn meet(one: &Arc, other: &Arc) -> Vec<(f64, f64)> {
    if away(one, other) {
        return vec![];
    }

    if let Some(ends) = together(one, other) {
        return ends.to_vec();
    }

    let mut found: Vec<(f64, f64)> = vec![];
    let mut left = vec![(*one, *other)];
    while let Some((a, b)) = left.pop() {
        if away(&a, &b) || a.misses(&b) || b.misses(&a) {
            continue;
        }

        if a.turns_from(&b)
            && let Some(place) = refined(one, other, ((a.from + a.to) / 2.0, (b.from + b.to) / 2.0))
            && (a.from..=a.to).contains(&place.0)
            && (b.from..=b.to).contains(&place.1)
        {
            add(&mut found, one, other, place);
            continue;
        }

        if a.size().max(b.size()) <= LEAST {
            add(&mut found, one, other, touching(&a, &b, one, other));
        } else if a.size() >= b.size() {
            left.extend(a.halves().map(|half| (half, b)));
        } else {
            left.extend(b.halves().map(|half| (a, half)));
        }
    }

    found
}

/// Adds `place` unless the curves do not part between it and one that was found already, on the way along either: one of
/// them may come through the same point of the other twice.
fn add(found: &mut Vec<(f64, f64)>, one: &Arc, other: &Arc, place: (f64, f64)) {
    // Places that are not even, as those of curves that cross often may be.
    let along = |curve: &Arc, beside: &Arc, from: f64, to: f64| {
        [0.23, 0.5, 0.81].iter().all(|share| beside.nearest(curve.curve.eval(from + (to - from) * share)).1 <= (2.0 * CLOSE).powi(2))
    };
    if !found.iter().any(|(at, there)| along(one, other, *at, place.0) && along(other, one, *there, place.1)) {
        found.push(place);
    }
}

fn away(a: &Arc, b: &Arc) -> bool {
    a.bounds.x0 > b.bounds.x1 + CLOSE || b.bounds.x0 > a.bounds.x1 + CLOSE || a.bounds.y0 > b.bounds.y1 + CLOSE || b.bounds.y0 > a.bounds.y1 + CLOSE
}

/// Where the curves meet near `at`, by Newton's method.
fn refined(one: &Arc, other: &Arc, at: (f64, f64)) -> Option<(f64, f64)> {
    let (along, across) = (one.curve.deriv(), other.curve.deriv());
    let (mut a, mut b) = at;
    for _ in 0..16 {
        let gap = other.curve.eval(b) - one.curve.eval(a);
        let (u, v) = (along.eval(a).to_vec2(), across.eval(b).to_vec2());
        let turn = u.cross(v);
        if turn == 0.0 {
            return None;
        }

        let step = (gap.cross(v) / turn, gap.cross(u) / turn);
        // An end is met exactly.
        (a, b) = ((a + step.0).clamp(0.0, 1.0), (b + step.1).clamp(0.0, 1.0));
        if step.0.abs() < 1e-14 && step.1.abs() < 1e-14 {
            break;
        }
    }

    ((other.curve.eval(b) - one.curve.eval(a)).hypot2() <= CLOSE.powi(2)).then_some((a, b))
}

/// Where the curves come nearest in two parts that are too small to cut: at an end of one of them if it lies on the
/// other, as where one curve goes on from another without a bend.
fn touching(a: &Arc, b: &Arc, one: &Arc, other: &Arc) -> (f64, f64) {
    let end = |part: &Arc| [0.0, 1.0].into_iter().find(|end| (part.from..=part.to).contains(end));
    let on = |curve: &Arc, point: Point| {
        let (t, distance) = curve.nearest(point);
        (distance <= CLOSE.powi(2)).then_some(t)
    };
    let ends = (end(a), end(b));
    if let (Some(at), Some(there)) = ends
        && (one.curve.eval(at) - other.curve.eval(there)).hypot2() <= CLOSE.powi(2)
    {
        return (at, there);
    }

    if let Some(at) = ends.0
        && let Some(there) = on(other, one.curve.eval(at))
    {
        return (at, there);
    }

    if let Some(there) = ends.1
        && let Some(at) = on(one, other.curve.eval(there))
    {
        return (at, there);
    }

    let mut place = ((a.from + a.to) / 2.0, (b.from + b.to) / 2.0);
    for _ in 0..8 {
        place.1 = other.nearest(one.curve.eval(place.0)).0;
        place.0 = one.nearest(other.curve.eval(place.1)).0;
    }

    place
}

/// Where the stretch begins and ends that the curves lie on each other for, which is between two of their ends.
fn together(one: &Arc, other: &Arc) -> Option<[(f64, f64); 2]> {
    let on = |curve: &Arc, point: Point| {
        let (t, distance) = curve.nearest(point);
        (distance <= CLOSE.powi(2)).then_some(t)
    };
    // The ends that the two share, as places along each.
    let mut shared: SmallVec<[(f64, f64); 4]> = SmallVec::new();
    for end in [0.0, 1.0] {
        shared.extend(on(other, one.curve.eval(end)).map(|there| (end, there)));
        shared.extend(on(one, other.curve.eval(end)).map(|at| (at, end)));
    }

    let low = shared.iter().copied().min_by(|a, b| a.0.total_cmp(&b.0))?;
    let high = shared.iter().copied().max_by(|a, b| a.0.total_cmp(&b.0))?;
    let long = (one.curve.eval(high.0) - one.curve.eval(low.0)).hypot2() > LEAST.powi(2) || high.0 - low.0 > 0.5;
    // Two cubic curves that are not the same have at most nine points in common.
    let same = |step| on(other, one.curve.eval(low.0 + (high.0 - low.0) * f64::from(step) / 10.0)).is_some();
    (long && (1..10).all(same)).then_some([low, high])
}
