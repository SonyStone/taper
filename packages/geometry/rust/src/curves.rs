//! What combining and crossing share: sides of an outline, and the size at which they are worked with.

use kurbo::{CubicBez, ParamCurve, ParamCurveNearest, Point, Vec2};

/// One side of an outline. A straight one has its control points on its ends.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Side {
    pub curve: CubicBez,
    pub straight: bool,
}

impl Side {
    pub fn new(curve: CubicBez) -> Self {
        Side { curve, straight: curve.p0 == curve.p1 && curve.p2 == curve.p3 }
    }

    pub fn line(from: Point, to: Point) -> Self {
        Side { curve: CubicBez::new(from, from, to, to), straight: true }
    }

    /// The point at `t`, for a straight side the share of its length.
    pub fn point(&self, t: f64) -> Point {
        if self.straight { self.curve.p0.lerp(self.curve.p3, t) } else { self.curve.eval(t) }
    }

    /// Where the side is nearest to `point`, and the square of how far that is.
    pub fn nearest(&self, point: Point) -> (f64, f64) {
        if self.straight {
            let along = self.curve.p3 - self.curve.p0;
            let t = ((point - self.curve.p0).dot(along) / along.hypot2()).clamp(0.0, 1.0);
            (t, (self.point(t) - point).hypot2())
        } else {
            let found = self.curve.nearest(point, 1e-12);
            (found.t, found.distance_sq)
        }
    }

    /// The part from `from` to `to`, which runs backwards if `to` is less.
    pub fn part(&self, from: f64, to: f64) -> Self {
        if self.straight {
            return Side::line(self.point(from), self.point(to));
        }

        let (low, high) = (from.min(to), from.max(to));
        let curve = if (low, high) == (0.0, 1.0) { self.curve } else { self.curve.subsegment(low..high) };
        let turned = CubicBez::new(curve.p3, curve.p2, curve.p1, curve.p0);
        Side { curve: if from <= to { curve } else { turned }, straight: false }
    }

    /// The side with its ends moved to `from` and `to`, each with its control point.
    pub fn between(&self, from: Point, to: Point) -> Self {
        if self.straight {
            return Side::line(from, to);
        }

        let CubicBez { p0, p1, p2, p3 } = self.curve;
        Side { curve: CubicBez::new(from, p1 + (from - p0), p2 + (to - p3), to), straight: false }
    }

    /// The length of its control polygon, which the side is not longer than.
    pub fn length(&self) -> f64 {
        let CubicBez { p0, p1, p2, p3 } = self.curve;
        (p1 - p0).hypot() + (p2 - p1).hypot() + (p3 - p2).hypot()
    }

    pub fn map(&self, place: impl Fn(Point) -> Point) -> Self {
        let CubicBez { p0, p1, p2, p3 } = self.curve;
        Side { curve: CubicBez::new(place(p0), place(p1), place(p2), place(p3)), ..*self }
    }
}

/// Brings outlines of any size to one of 512 to 1024, so that what is too small to matter is the same for all of them. It
/// scales by a power of two and moves only what lies very far out, so that points come back exactly as they were.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    scale: f64,
    center: Vec2,
}

impl Frame {
    /// The frame of `points`; none where they all lie in one place or one of them is not finite.
    pub fn around(points: impl Iterator<Item = Point>) -> Option<Self> {
        let [mut left, mut top, mut right, mut bottom] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        let mut finite = true;
        for Point { x, y } in points {
            finite &= x.is_finite() && y.is_finite();
            [left, top, right, bottom] = [left.min(x), top.min(y), right.max(x), bottom.max(y)];
        }

        let extent = (right - left).max(bottom - top);
        if !finite || !extent.is_finite() || extent <= 0.0 {
            return None;
        }

        let farthest = left.abs().max(right.abs()).max(top.abs()).max(bottom.abs());
        let center = if farthest > FAR * extent { Vec2::new((left + right) / 2.0, (top + bottom) / 2.0) } else { Vec2::ZERO };
        Some(Frame { scale: (9.0 - extent.log2().floor()).exp2(), center })
    }

    /// How much larger things are in the frame.
    pub fn scale(&self) -> f64 {
        self.scale
    }

    pub fn place(&self, point: Point) -> Point {
        ((point.to_vec2() - self.center) * self.scale).to_point()
    }

    pub fn restore(&self, point: Point) -> Point {
        (point.to_vec2() / self.scale + self.center).to_point()
    }
}

/// How many times its size away an outline is moved.
const FAR: f64 = 1024.0;
