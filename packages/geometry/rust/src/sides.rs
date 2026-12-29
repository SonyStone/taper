//! Makes whole sides again of the pieces that sides were cut into, and of pieces of sides that lie on each other.

use kurbo::{ParamCurveArea, Point};

use crate::curves::Side;

/// A part of the side `source` of the input, from `start` to `end` along it, which lead from `from` to `to`.
#[derive(Clone, Debug)]
pub struct Piece {
    pub from: Point,
    pub to: Point,
    pub source: usize,
    pub start: f64,
    pub end: f64,
}

impl Piece {
    pub fn side(&self, sources: &[Side]) -> Side {
        sources[self.source].part(self.start, self.end).between(self.from, self.to)
    }
}

/// The closed line of `pieces` with as few sides as the input gives, two at least, each with the side of the input that it
/// is from; none for a line that holds nothing.
pub fn whole_sides(pieces: Vec<Piece>, sources: &[Side]) -> Option<Vec<(usize, Side)>> {
    let pieces = started(seen(pieces, sources), sources);
    let mut runs: Vec<Run> = vec![];
    for (index, piece) in pieces.iter().enumerate() {
        if !runs.last_mut().is_some_and(|run| run.go_on(piece, sources)) {
            runs.push(Run { source: piece.source, start: piece.start, end: piece.end, pieces: vec![&pieces[index]] });
        }
    }

    // The line may begin in the middle of a side.
    while runs.len() > 2 {
        let first = runs[0].pieces.clone();
        let mut last = runs[runs.len() - 1].clone();
        if !first.iter().all(|piece| last.go_on(piece, sources)) {
            break;
        }

        runs.remove(0);
        *runs.last_mut()? = last;
    }

    let sides: Vec<(usize, Side)> = runs.iter().map(|run| (run.source, run.side(sources))).collect();
    let area: f64 = sides
        .iter()
        .map(|(_, side)| if side.straight { kurbo::Line::new(side.curve.p0, side.curve.p3).signed_area() } else { side.curve.signed_area() })
        .sum();
    if area.abs() <= NOTHING * sides.iter().map(|(_, side)| side.length()).sum::<f64>() {
        return None;
    }

    // One curve that ends where it starts.
    if let [(source, side)] = sides.as_slice() {
        return Some(vec![(*source, side.part(0.0, 0.5)), (*source, side.part(0.5, 1.0))]);
    }

    Some(sides)
}

/// What cannot be told apart, in the size of a `Frame`: a ten-millionth of all of it, as numbers of single precision have it.
pub const NOTHING: f64 = 1e-4;

/// `pieces` without those too small to see, what remains joined up.
fn seen(mut pieces: Vec<Piece>, sources: &[Side]) -> Vec<Piece> {
    let tiny = |piece: &Piece| {
        let kurbo::CubicBez { p0, p1, p2, p3 } = piece.side(sources).curve;
        [p1, p2, p3].iter().all(|point| (*point - p0).hypot2() <= NOTHING.powi(2))
    };
    let Some(first) = pieces.iter().position(|piece| !tiny(piece)) else {
        return vec![];
    };

    pieces.rotate_left(first);
    let mut kept: Vec<Piece> = vec![];
    for mut piece in pieces {
        if let Some(last) = kept.last() {
            if tiny(&piece) && (piece.to - last.to).hypot2() <= NOTHING.powi(2) {
                continue;
            }

            piece.from = last.to;
        }

        kept.push(piece);
    }

    let start = kept[0].from;
    if let Some(last) = kept.last_mut() {
        last.to = start;
    }

    kept
}

/// The same line from where a side of the input begins or ends, if it comes through such a point.
fn started(mut pieces: Vec<Piece>, sources: &[Side]) -> Vec<Piece> {
    let corner = |index: usize| {
        let (before, piece) = (&pieces[(index + pieces.len() - 1) % pieces.len()], &pieces[index]);
        let goes_on = before.source == piece.source && (before.end - before.start) * (piece.end - piece.start) > 0.0;
        let own = piece.start == 0.0 || piece.start == 1.0;
        // Straight sides that go on in one line are one.
        let bends = !sources[before.source].straight || !sources[piece.source].straight || offset(piece.from, before.from, piece.to) > NOTHING;
        (!goes_on || own) && bends
    };
    let own = |index: usize| corner(index) && [0.0, 1.0].contains(&pieces[index].start);
    let count = pieces.len();
    if let Some(first) = (0..count).find(|index| own(*index)).or_else(|| (0..count).find(|index| corner(*index))) {
        pieces.rotate_left(first);
    }

    pieces
}

impl Side {
    /// Whether nothing of the side lies between two places of it.
    fn stays(&self, one: f64, other: f64) -> bool {
        (self.point((one + other) / 2.0) - self.point(one)).hypot2() <= NOTHING.powi(2)
            && (self.point(other) - self.point(one)).hypot2() <= NOTHING.powi(2)
    }
}

/// Pieces that are one side: the part of `source` from `start` to `end`.
#[derive(Clone)]
struct Run<'a> {
    source: usize,
    start: f64,
    end: f64,
    pieces: Vec<&'a Piece>,
}

impl<'a> Run<'a> {
    /// Takes `piece` in if one side covers it too.
    fn go_on(&mut self, piece: &'a Piece, sources: &[Side]) -> bool {
        let (own, other) = (&sources[self.source], &sources[piece.source]);
        let way = (self.end - self.start).signum();
        if own.straight && other.straight {
            let from = self.pieces[0].from;
            let along = piece.to - from;
            let straight = self.pieces.iter().all(|passed| offset(passed.to, from, piece.to) <= NOTHING)
                && self.pieces.iter().chain([&piece]).all(|passed| (passed.to - passed.from).dot(along) >= 0.0);
            if !straight {
                return false;
            }
        } else if own.straight || other.straight {
            return false;
        } else if piece.source == self.source {
            if way != (piece.end - piece.start).signum() || !own.stays(self.end, piece.start) {
                return false;
            }

            self.end = piece.end;
        } else if let Some(end) = follow(own, self.end, way, piece, sources) {
            self.end = end;
        } else {
            // The sides may lie on each other, and only that of the piece goes all the way.
            let way = (piece.end - piece.start).signum();
            let start = other.nearest(self.pieces[0].from).0;
            let end = self.pieces.iter().try_fold(start, |at, passed| follow(other, at, way, passed, sources));
            if !end.is_some_and(|end| other.stays(end, piece.start)) {
                return false;
            }

            (self.source, self.start, self.end) = (piece.source, start, piece.end);
        }

        self.pieces.push(piece);
        true
    }

    fn side(&self, sources: &[Side]) -> Side {
        let (from, to) = (self.pieces[0].from, self.pieces[self.pieces.len() - 1].to);
        sources[self.source].part(self.start, self.end).between(from, to)
    }
}

/// Where `side` has the end of `piece`, if it goes the same way from `from` on, `way` being 1 or -1. Two cubic curves have
/// at most nine points in common, so one that comes through both ends of the piece and eight points between is the same.
fn follow(side: &Side, from: f64, way: f64, piece: &Piece, sources: &[Side]) -> Option<f64> {
    let part = piece.side(sources);
    let mut at = from;
    for step in 1..=9 {
        let (next, distance) = side.nearest(part.point(f64::from(step) / 9.0));
        // Between two of the points it may still go round a loop.
        let between = part.nearest(side.point((at + next) / 2.0)).1;
        if distance.max(between) > NOTHING.powi(2) || (next - at) * way < 0.0 {
            return None;
        }

        at = next;
    }

    Some(at)
}

/// How far `point` lies from the line through `from` and `to`.
fn offset(point: Point, from: Point, to: Point) -> f64 {
    let along = to - from;
    let length = along.hypot();
    if length > 0.0 { along.cross(point - from).abs() / length } else { (point - from).hypot() }
}
