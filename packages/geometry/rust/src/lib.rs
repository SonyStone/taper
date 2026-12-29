//! Works with the outlines of shapes. JavaScript calls it through `packages/geometry/src/index.ts`, which describes what
//! goes in and comes out as lists of numbers.

mod combine;
mod crossings;
mod curves;
mod offset;
mod sides;
mod thin;

use combine::{Contour, Fill, How, combine};
use curves::Side;
use kurbo::{CubicBez, Point};
use offset::{Asked, beside, moved};
use thin::{Leads, Stay, thin};

/// Room for `count` numbers, which [`release`] gives back.
#[unsafe(no_mangle)]
pub extern "C" fn reserve(count: usize) -> *mut f64 {
    into_raw(vec![0.0; count])
}

/// Gives back the room of `count` numbers at `at`.
///
/// # Safety
/// `at` and `count` are those of a call of [`reserve`], or of a result and its length, and are not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(at: *mut f64, count: usize) {
    // SAFETY: every list handed out is a boxed slice of exactly `count` numbers, see `into_raw`.
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, count)) });
}

/// Has outlines looked at from another side, `quarters` of a turn away, in all calls that follow: a call may break off for
/// some, and the module with it, that a new one gets right this way.
#[unsafe(no_mangle)]
pub extern "C" fn turn(quarters: u32) {
    combine::FIRST_TURN.store(quarters, std::sync::atomic::Ordering::Relaxed);
}

/// The outline of what `count` numbers at `at` ask for: how to combine, the fill rule, then the areas. The result starts
/// with its own length and how many lines it has, -1 where there is none.
///
/// # Safety
/// `at` is the start of `count` numbers from [`reserve`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn combined(at: *const f64, count: usize) -> *mut f64 {
    // SAFETY: the caller promises that the numbers are there.
    let mut numbers = Numbers(unsafe { std::slice::from_raw_parts(at, count) });
    let how = match numbers.next() as u32 {
        0 => How::Unite,
        1 => How::Subtract,
        2 => How::Intersect,
        _ => How::Exclude,
    };
    let fill = if numbers.next() == 0.0 { Fill::NonZero } else { Fill::EvenOdd };
    let areas: Vec<Vec<Contour>> = (0..numbers.count()).map(|_| (0..numbers.count()).map(|_| numbers.contour()).collect()).collect();
    answer_lines(combine(&areas, how, fill))
}

/// The outline of what lies within a distance of areas and lines, or on one side of a line the lines at that distance:
/// the distance, how far curves may be off, 1 for pointed corners, 1 for one side of the lines, then how many closed
/// lines around areas there are, those, how many lines, and those. The result is that of [`combined`].
///
/// # Safety
/// `at` is the start of `count` numbers from [`reserve`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn offset(at: *const f64, count: usize) -> *mut f64 {
    // SAFETY: the caller promises that the numbers are there.
    let mut numbers = Numbers(unsafe { std::slice::from_raw_parts(at, count) });
    let asked = Asked { distance: numbers.next(), tolerance: numbers.next(), pointed: numbers.next() != 0.0 };
    let one_sided = numbers.next() != 0.0;
    let areas: Vec<Contour> = (0..numbers.count()).map(|_| numbers.contour()).collect();
    let lines: Vec<Contour> = (0..numbers.count()).map(|_| numbers.sides()).collect();
    answer_lines(if one_sided {
        lines.iter().map(|line| beside(line, &asked)).collect::<Option<Vec<_>>>().map(|found| found.concat())
    } else {
        moved(&areas, &lines, &asked)
    })
}

/// How many `lines` there are, and each as how many curves it has, its start and those; -1 for none.
fn answer_lines(lines: Option<Vec<Contour>>) -> *mut f64 {
    let Some(lines) = lines else {
        return answer(vec![0.0, -1.0]);
    };

    let mut out = vec![0.0, lines.len() as f64];
    for line in &lines {
        out.extend([line.len() as f64, line[0].curve.p0.x, line[0].curve.p0.y]);
        for Side { curve: CubicBez { p1, p2, p3, .. }, .. } in line {
            out.extend([p1.x, p1.y, p2.x, p2.y, p3.x, p3.y]);
        }
    }

    answer(out)
}

/// Where the curves of `count` numbers at `at`, eight each, cross each other and themselves, or with `first` where the
/// first of them crosses the others. The result starts with its own length, then come a curve, how far along it, the
/// other curve and how far along that.
///
/// # Safety
/// `at` is the start of `count` numbers from [`reserve`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn crossed(at: *const f64, count: usize, first: bool) -> *mut f64 {
    // SAFETY: the caller promises that the numbers are there.
    let numbers = unsafe { std::slice::from_raw_parts(at, count) };
    let curves: Vec<CubicBez> = numbers.chunks_exact(8).map(|n| CubicBez::new((n[0], n[1]), (n[2], n[3]), (n[4], n[5]), (n[6], n[7]))).collect();
    let found = if first { crossings::with_first(&curves) } else { crossings::among(&curves) };
    let mut out = Vec::with_capacity(1 + 4 * found.len());
    out.push(0.0);
    for crossings::Crossing { one, at, other, there } in found {
        out.extend([one as f64, at, other as f64, there]);
    }

    answer(out)
}

/// The points that stay of the line of `count` numbers at `at`: 1 for a closed one, the tolerance, for each of its points
/// 1 if it has to stay, after their number, and its curves as a contour. The result starts with its own length, then come
/// for each point its index, 1 if it is soft, what leads on from it (0 the same, 1 a straight line, 2 a curve) and the two
/// control points of that.
///
/// # Safety
/// `at` is the start of `count` numbers from [`reserve`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn thinned(at: *const f64, count: usize) -> *mut f64 {
    // SAFETY: the caller promises that the numbers are there.
    let mut numbers = Numbers(unsafe { std::slice::from_raw_parts(at, count) });
    let closed = numbers.next() != 0.0;
    let tolerance = numbers.next();
    let fixed: Vec<bool> = (0..numbers.count()).map(|_| numbers.next() != 0.0).collect();
    let mut out = vec![0.0];
    for Stay { index, soft, leads } in thin(&numbers.sides(), closed, &fixed, tolerance) {
        let (kind, a, b) = match leads {
            Leads::Same => (0.0, Point::ZERO, Point::ZERO),
            Leads::Straight => (1.0, Point::ZERO, Point::ZERO),
            Leads::Curve(a, b) => (2.0, a, b),
        };
        out.extend([index as f64, f64::from(u8::from(soft)), kind, a.x, a.y, b.x, b.y]);
    }

    answer(out)
}

struct Numbers<'a>(&'a [f64]);

impl Numbers<'_> {
    fn next(&mut self) -> f64 {
        let (first, rest) = self.0.split_first().expect("a list ends early");
        self.0 = rest;
        *first
    }

    fn count(&mut self) -> usize {
        self.next() as usize
    }

    fn point(&mut self) -> Point {
        Point::new(self.next(), self.next())
    }

    /// A line of curves.
    fn sides(&mut self) -> Contour {
        let count = self.count();
        let mut from = self.point();
        (0..count)
            .map(|_| {
                let curve = CubicBez::new(from, self.point(), self.point(), self.point());
                from = curve.p3;
                Side::new(curve)
            })
            .collect()
    }

    /// A line of curves, led back to its start.
    fn contour(&mut self) -> Contour {
        let mut sides = self.sides();
        if let (Some(first), Some(last)) = (sides.first(), sides.last())
            && first.curve.p0 != last.curve.p3
        {
            sides.push(Side::line(last.curve.p3, first.curve.p0));
        }

        sides
    }
}

/// Hands `numbers` out, the first of them set to how many there are.
fn answer(mut numbers: Vec<f64>) -> *mut f64 {
    numbers[0] = numbers.len() as f64;
    into_raw(numbers)
}

fn into_raw(numbers: Vec<f64>) -> *mut f64 {
    Box::into_raw(numbers.into_boxed_slice()).cast()
}
