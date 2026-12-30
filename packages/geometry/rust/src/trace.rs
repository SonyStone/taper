//! Makes shapes of a picture: areas of one color each, or the lines that a drawing is made of. VTracer finds where colors
//! change and where lines run; what is painted with what, and over what, is told here.

use kurbo::{CubicBez, ParamCurve, ParamCurveArclen, Point};
use visioncortex::BinaryImage;
use vtracer::fitter::{CurveFitter, FitParams, FittedGeom, SplineFitter};
use vtracer::frontend::WatershedHierarchy;
use vtracer::ir::{PathCmd, RegionMask};
use vtracer::simplify::{CurvePass, SimplifyCurves};
use vtracer::{Clustering, ColorImage, Config, FitMode, PointF64, PointI32};

/// A picture that shapes are made of, more than once with other settings.
pub struct Tracer {
    width: usize,
    height: usize,
    /// Four bytes for each pixel, row by row, the colors already times the alpha.
    pixels: Vec<u8>,
    /// Where colors change, and how much; found with the first call that needs it.
    borders: Option<(ColorImage, WatershedHierarchy)>,
}

/// One shape of a picture.
pub struct Traced {
    pub color: [f64; 3],
    pub opacity: f64,
    /// Lines around an area, one outside and others around its holes, or a line with a width.
    pub lines: Vec<TracedLine>,
    pub width: Option<f64>,
}

pub struct TracedLine {
    pub closed: bool,
    pub curves: Vec<CubicBez>,
    /// Where the line is narrower than its width: the number of the curve and how far along it, and the share there.
    pub widths: Vec<(f64, f64)>,
}

impl Tracer {
    pub fn new(pixels: Vec<u8>, width: usize, height: usize) -> Self {
        Self { width, height, pixels, borders: None }
    }

    /// The areas of the picture, the larger ones below, about twice as many for every 25.5 of `detail`. They lie on each
    /// other by a pixel, so that nothing shows between them; what is not painted stays free.
    pub fn areas(&mut self, detail: u32) -> Vec<Traced> {
        let regions = self.regions(detail);
        let fitter = SplineFitter::new(FitParams::default());
        let simpler = SimplifyCurves { tolerance: TOLERANCE, corner_threshold: FitParams::default().corner_threshold };
        (0..regions.paints.len())
            .filter_map(|region| {
                let [r, g, b, alpha] = regions.paints[region];
                let lines: Vec<TracedLine> =
                    fitter.fit_region(&regions.mask(region)).into_iter().filter_map(|line| closed_line(simpler.ring(line))).collect();
                (!lines.is_empty()).then_some(Traced { color: [r, g, b], opacity: alpha, lines, width: None })
            })
            .collect()
    }

    /// The lines of a drawing on light paper: what is darker than `darkness`, from 0 to 255, along its middle and as wide
    /// as it is there.
    pub fn lines(&self, darkness: u8) -> Vec<Traced> {
        let on_paper = self.over([255; 3]);
        let config = Config {
            clustering: Clustering::Binary,
            mode: FitMode::LineArt,
            binary_threshold: darkness,
            filter_speckle: SMALLEST_SIDE,
            optimize: 0,
            simplify: Some(TOLERANCE),
            ..Config::default()
        };
        let ink: Vec<bool> = on_paper.pixels.chunks_exact(4).map(|p| intensity(p) < u32::from(darkness)).collect();
        let Some(drawing) = config.build().ok().and_then(|pipeline| pipeline.finish(&pipeline.segment(&on_paper).ok()?).ok()) else {
            return vec![];
        };
        let reach = Reach::new(&ink, self.width, self.height);
        drawing
            .shapes
            .iter()
            .flat_map(|shape| &shape.path.subpaths)
            .filter_map(|path| self.line(curves_of(&path.commands), path.commands.last() == Some(&PathCmd::Close), &reach))
            .collect()
    }

    /// How dark ink has to be to be told from paper: the value that parts all pixels into two groups that differ the most
    /// from each other and the least among themselves (N. Otsu, "A threshold selection method from gray-level histograms").
    pub fn darkness(&self) -> u8 {
        let mut counts = [0u64; 256];
        for pixel in self.over([255; 3]).pixels.chunks_exact(4) {
            counts[intensity(pixel) as usize] += 1;
        }

        let all: f64 = counts.iter().map(|&count| count as f64).sum();
        let whole: f64 = counts.iter().enumerate().map(|(value, &count)| value as f64 * count as f64).sum();
        let (mut below, mut sum, mut best) = (0.0, 0.0, (0.0, 128));
        for (value, count) in counts.iter().map(|&count| count as f64).enumerate() {
            below += count;
            sum += value as f64 * count;
            if below > 0.0 && below < all {
                let between = below * (all - below) * (sum / below - (whole - sum) / (all - below)).powi(2);
                if between > best.0 {
                    best = (between, value + 1);
                }
            }
        }

        best.1 as u8
    }

    /// The picture on paper of one color.
    fn over(&self, paper: [u8; 3]) -> ColorImage {
        let pixels = self.pixels.chunks_exact(4).flat_map(|p| {
            let free = 255 - u32::from(p[3]);
            let on = |channel: usize| (u32::from(p[channel]) + (u32::from(paper[channel]) * free + 127) / 255).min(255) as u8;
            [on(0), on(1), on(2), 255]
        });
        ColorImage { pixels: pixels.collect(), width: self.width, height: self.height }
    }

    /// The paper that what is painted differs from the most, so that where it ends is a change of color as well.
    fn paper(&self) -> [u8; 3] {
        let corners: Vec<[u8; 3]> = (0..8u8).rev().map(|corner| [0, 1, 2].map(|channel| if corner >> channel & 1 == 1 { 255 } else { 0 })).collect();
        let mut alike = [0.0; 8];
        for p in self.pixels.chunks_exact(4).filter(|p| p[3] > 0) {
            for (corner, alike) in corners.iter().zip(&mut alike) {
                let away = (0..3)
                    .map(|channel| (u32::from(p[channel]) * 255 / u32::from(p[3])).min(255).abs_diff(u32::from(corner[channel])))
                    .max()
                    .unwrap_or(0);
                *alike += f64::from(p[3]) / f64::from(away + 1);
            }
        }

        let best = (0..8).fold(0, |best, corner| if alike[corner] < alike[best] { corner } else { best });
        corners[best]
    }

    fn regions(&mut self, detail: u32) -> Regions {
        if self.borders.is_none() {
            let image = self.over(self.paper());
            self.borders = WatershedHierarchy::build(&image).ok().map(|borders| (image, borders));
        }

        let (width, height) = (self.width, self.height);
        let Some((image, borders)) = &self.borders else {
            return Regions { width, height, labels: vec![], paints: vec![], boxes: vec![] };
        };
        // Layers lie on each other from the whole picture up to its smallest parts, and the topmost is what a pixel is of.
        let cut = borders.cut(image, detail, SMALLEST_SIDE * SMALLEST_SIDE);
        let mut labels = vec![0u32; width * height];
        for (label, layer) in cut.layers.iter().enumerate() {
            let mask = &layer.mask;
            for y in 0..mask.height() {
                let row = (mask.offset.y as usize + y) * width + mask.offset.x as usize;
                for x in 0..mask.width() {
                    if mask.image.get_pixel(x, y) {
                        labels[row + x] = label as u32;
                    }
                }
            }
        }

        self.join_blurs(&mut labels, cut.layers.len());
        let paints = self.paints(&labels, cut.layers.len());
        Regions::new(width, height, labels, paints)
    }

    /// Whether all pixels beside pixel `at` have its label.
    fn is_inside(&self, labels: &[u32], at: usize) -> bool {
        let (width, own) = (self.width, labels[at]);
        let x = at % width;
        (x == 0 || labels[at - 1] == own)
            && (x + 1 == width || labels[at + 1] == own)
            && (at < width || labels[at - width] == own)
            && (at + width >= labels.len() || labels[at + width] == own)
    }

    /// Gives the pixels of labels that are only the soft edge between two others to those: ones so thin that all of their
    /// pixels lie at an edge, with colors in between those on both sides. A thin line is darker or lighter than both.
    fn join_blurs(&self, labels: &mut [u32], count: usize) {
        let mut thin = vec![true; count];
        (0..labels.len()).filter(|&at| self.is_inside(labels, at)).for_each(|at| thin[labels[at] as usize] = false);
        let (width, height) = (self.width as isize, self.height as isize);
        let color = |at: usize| -> [i32; 4] { std::array::from_fn(|channel| i32::from(self.pixels[at * 4 + channel])) };
        // The first pixel of another label on the way.
        let beyond = |at: usize, (dx, dy): (isize, isize)| {
            let (mut x, mut y) = (at as isize % width, at as isize / width);
            loop {
                (x, y) = (x + dx, y + dy);
                if x < 0 || y < 0 || x >= width || y >= height {
                    return None;
                }

                let other = (y * width + x) as usize;
                if labels[other] != labels[at] {
                    return Some(other);
                }
            }
        };
        let mut sizes = vec![0usize; count];
        // The pixels in between, each with the label whose color it is nearer to.
        let mut blurred: Vec<Vec<(usize, u32)>> = vec![vec![]; count];
        for at in (0..labels.len()).filter(|&at| thin[labels[at] as usize]) {
            let label = labels[at] as usize;
            sizes[label] += 1;
            let own = color(at);
            let away = |other: usize| color(other).iter().zip(own).map(|(there, here)| (there - here).abs()).sum::<i32>();
            let between = [(1, 0), (0, 1), (1, 1), (1, -1)].into_iter().find_map(|(dx, dy)| {
                let (one, other) = (beyond(at, (-dx, -dy))?, beyond(at, (dx, dy))?);
                let (a, b) = (color(one), color(other));
                (labels[one] != labels[other] && (0..4).all(|c| own[c] >= a[c].min(b[c]) - NOISE && own[c] <= a[c].max(b[c]) + NOISE))
                    .then(|| if away(one) <= away(other) { labels[one] } else { labels[other] })
            });
            blurred[label].extend(between.map(|label| (at, label)));
        }

        for (_, pixels) in blurred.into_iter().enumerate().filter(|(label, pixels)| pixels.len() == sizes[*label]) {
            pixels.into_iter().for_each(|(at, nearer)| labels[at] = nearer);
        }
    }

    /// The color and the opacity of the pixels of each label, none where most of them are not painted. Pixels along an edge
    /// have some of the color beyond it, and count only where there are no others.
    fn paints(&self, labels: &[u32], count: usize) -> Vec<Option<[f64; 4]>> {
        // For pixels inside, then for all: the sums of the colors, and how many have each alpha.
        let mut sums = vec![[([0u64; 3], 0u64); 2]; count];
        let mut alphas = vec![[0u32; 256]; count];
        let mut inner = vec![[0u32; 256]; count];
        for (at, p) in self.pixels.chunks_exact(4).enumerate() {
            let label = labels[at] as usize;
            let within = self.is_inside(labels, at);
            for (sum, _) in sums[label].iter_mut().zip([within, true]).filter(|(_, counts)| *counts) {
                (0..3).for_each(|channel| sum.0[channel] += u64::from(p[channel]));
                sum.1 += u64::from(p[3]);
            }

            alphas[label][usize::from(p[3])] += 1;
            if within {
                inner[label][usize::from(p[3])] += 1;
            }
        }

        (0..count)
            .map(|label| {
                let part = usize::from(sums[label][0].1 == 0);
                let alpha = middle(if part == 0 { &inner[label] } else { &alphas[label] })?;
                let (colors, weight) = sums[label][part];
                (alpha > 0 && weight > 0).then(|| {
                    let [r, g, b] = colors.map(|sum| (sum as f64 * 255.0 / weight as f64).round().min(255.0));
                    [r, g, b, alpha as f64 / 255.0]
                })
            })
            .collect()
    }

    /// The line along `curves`, as wide as the ink reaches from there, in the color it has.
    fn line(&self, mut curves: Vec<CubicBez>, closed: bool, reach: &Reach) -> Option<Traced> {
        if !closed {
            for _ in 0..2 {
                curves = without_covered_end(curves, reach);
                curves = curves.iter().rev().map(|c| CubicBez::new(c.p3, c.p2, c.p1, c.p0)).collect();
            }
        }

        let places = places_on(&curves, closed);
        let halves = evened(&places.iter().map(|&(_, point)| reach.at(point)).collect::<Vec<_>>(), closed);
        let half = halves.iter().copied().fold(0.5, f64::max);
        let marks: Vec<(f64, f64)> = places.iter().zip(&halves).map(|(&(at, _), own)| (at, own / half)).collect();
        let widths = plainest(&marks, (WIDTH_TOLERANCE / half).max(0.03));
        // What most of it has, whatever it crosses.
        let mut counts = [[0u32; 256]; 4];
        for (_, point) in &places {
            let (x, y) = ((point.x.max(0.0) as usize).min(self.width - 1), (point.y.max(0.0) as usize).min(self.height - 1));
            let p = &self.pixels[(y * self.width + x) * 4..][..4];
            if let Some(alpha) = std::num::NonZeroU32::new(u32::from(p[3])) {
                (0..3).for_each(|channel| counts[channel][((u32::from(p[channel]) * 255 + alpha.get() / 2) / alpha).min(255) as usize] += 1);
                counts[3][alpha.get() as usize] += 1;
            }
        }

        let [r, g, b, alpha] = counts.map(|counts| middle(&counts).map(|value| value as f64));
        Some(Traced { color: [r?, g?, b?], opacity: alpha? / 255.0, lines: vec![TracedLine { closed, curves, widths }], width: Some(half * 2.0) })
    }
}

/// Parts of a picture, each of one paint, from the largest to the smallest.
struct Regions {
    width: usize,
    height: usize,
    /// The region of each pixel, `NONE` where nothing is painted.
    labels: Vec<u32>,
    paints: Vec<[f64; 4]>,
    /// The first and the last column and row of each.
    boxes: Vec<[usize; 4]>,
}

const NONE: u32 = u32::MAX;

impl Regions {
    fn new(width: usize, height: usize, mut labels: Vec<u32>, paints: Vec<Option<[f64; 4]>>) -> Self {
        let mut sizes = vec![0usize; paints.len()];
        labels.iter().for_each(|&label| sizes[label as usize] += 1);
        let mut order: Vec<usize> = (0..paints.len()).filter(|&label| sizes[label] > 0 && paints[label].is_some()).collect();
        order.sort_by_key(|&label| std::cmp::Reverse(sizes[label]));
        let mut places = vec![NONE; paints.len()];
        order.iter().enumerate().for_each(|(place, &label)| places[label] = place as u32);
        let mut boxes = vec![[width, height, 0, 0]; order.len()];
        for (at, label) in labels.iter_mut().enumerate() {
            *label = places[*label as usize];
            if *label != NONE {
                let (x, y) = (at % width, at / width);
                let [left, top, right, bottom] = &mut boxes[*label as usize];
                (*left, *top, *right, *bottom) = ((*left).min(x), (*top).min(y), (*right).max(x), (*bottom).max(y));
            }
        }

        Self { width, height, labels, paints: order.iter().filter_map(|&label| paints[label]).collect(), boxes }
    }

    /// The pixels to paint for `region`: its own, those beside them of what covers it, and holes that this fills.
    fn mask(&self, region: usize) -> RegionMask {
        let [left, top, right, bottom] = self.boxes[region];
        let (left, top) = (left.saturating_sub(1), top.saturating_sub(1));
        let (width, height) = ((right + 2).min(self.width) - left, (bottom + 2).min(self.height) - top);
        let label = |x: usize, y: usize| self.labels[(top + y) * self.width + left + x];
        let own = |x: usize, y: usize| label(x, y) == region as u32;
        let covered = |x: usize, y: usize| {
            let above = label(x, y);
            above != NONE && above > region as u32 && self.paints[above as usize][3] == 1.0
        };
        let mut painted = vec![false; width * height];
        for y in 0..height {
            for x in 0..width {
                painted[y * width + x] = own(x, y)
                    || (covered(x, y)
                        && (x.saturating_sub(1)..(x + 2).min(width)).any(|x| (y.saturating_sub(1)..(y + 2).min(height)).any(|y| own(x, y))));
            }
        }

        // What lies free and cannot be left without crossing what is painted is a hole.
        let mut seen = painted.clone();
        let mut hole = vec![];
        for start in 0..width * height {
            if seen[start] {
                continue;
            }

            hole.clear();
            hole.push(start);
            seen[start] = true;
            let mut fills = true;
            let mut next = 0;
            while next < hole.len() {
                let (x, y) = (hole[next] % width, hole[next] / width);
                next += 1;
                fills &= x > 0 && y > 0 && x + 1 < width && y + 1 < height && covered(x, y);
                let beside = [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)];
                for at in beside.into_iter().filter(|&(x, y)| x < width && y < height).map(|(x, y)| y * width + x) {
                    if !seen[at] {
                        seen[at] = true;
                        hole.push(at);
                    }
                }
            }

            if fills {
                hole.iter().for_each(|&at| painted[at] = true);
            }
        }

        let mut image = BinaryImage::new_w_h(width, height);
        painted.iter().enumerate().filter(|(_, painted)| **painted).for_each(|(at, _)| image.set_pixel(at % width, at / width, true));
        RegionMask::new(image, PointI32 { x: left as i32, y: top as i32 })
    }
}

/// Where the ink around each of its pixels ends.
struct Reach {
    width: usize,
    height: usize,
    /// The nearest pixel without ink, of a picture with one more row and column of paper on every side.
    papers: Vec<usize>,
}

impl Reach {
    fn new(ink: &[bool], width: usize, height: usize) -> Self {
        let (w, h) = (width + 2, height + 2);
        let mut squares = vec![0.0; w * h];
        for (at, _) in ink.iter().enumerate().filter(|(_, ink)| **ink) {
            squares[(at / width + 1) * w + at % width + 1] = f64::MAX;
        }

        let mut papers: Vec<usize> = (0..w * h).collect();
        for x in 0..w {
            nearest(&mut squares, &mut papers, x, w, h);
        }
        for y in 0..h {
            nearest(&mut squares, &mut papers, y * w, 1, w);
        }

        Self { width: w, height: h, papers }
    }

    /// From a point to the edge of the ink around it.
    fn at(&self, point: Point) -> f64 {
        // Counted from the middle of the first pixel of the border.
        let (x, y) = ((point.x + 0.5).clamp(0.0, self.width as f64 - 1.0), (point.y + 0.5).clamp(0.0, self.height as f64 - 1.0));
        [(x.floor(), y.floor()), (x.ceil(), y.floor()), (x.floor(), y.ceil()), (x.ceil(), y.ceil())]
            .into_iter()
            .map(|(column, row)| {
                let paper = self.papers[row as usize * self.width + column as usize];
                // Paper starts half a pixel before the middle of its first one.
                ((paper % self.width) as f64 - x).hypot((paper / self.width) as f64 - y) - 0.5
            })
            .fold(f64::MAX, f64::min)
            .max(0.25)
    }
}

/// Makes of every value the least of all values of its row plus the square of how far those are, and takes over whose it
/// is (P. Felzenszwalb and D. Huttenlocher, "Distance transforms of sampled functions").
fn nearest(values: &mut [f64], owners: &mut [usize], start: usize, step: usize, count: usize) {
    let row: Vec<(f64, usize)> = (0..count).map(|index| (values[start + index * step], owners[start + index * step])).collect();
    // The parabolas that are lowest somewhere, and from where on.
    let mut lowest: Vec<(usize, f64)> = vec![];
    for (index, &(value, _)) in row.iter().enumerate().filter(|(_, (value, _))| *value < f64::MAX) {
        let mut from = f64::NEG_INFINITY;
        while let Some(&(last, begins)) = lowest.last() {
            let (a, b) = (last as f64, index as f64);
            from = (value + b * b - row[last].0 - a * a) / (2.0 * (b - a));
            if from > begins {
                break;
            }

            lowest.pop();
            from = f64::NEG_INFINITY;
        }

        lowest.push((index, from));
    }

    let mut place = 0;
    for index in 0..count {
        while place + 1 < lowest.len() && lowest[place + 1].1 <= index as f64 {
            place += 1;
        }

        if let Some(&(own, _)) = lowest.get(place) {
            values[start + index * step] = row[own].0 + (index as f64 - own as f64).powi(2);
            owners[start + index * step] = row[own].1;
        }
    }
}

/// Places along `curves` close to each other: the number of the curve and how far along it, and where that is.
fn places_on(curves: &[CubicBez], closed: bool) -> Vec<(f64, Point)> {
    let mut places = vec![];
    for (index, curve) in curves.iter().enumerate() {
        let steps = (curve.arclen(0.1) / WIDTH_STEP).ceil().max(1.0) as usize;
        places.extend((0..steps).map(|step| step as f64 / steps as f64).map(|t| (index as f64 + t, curve.eval(t))));
    }

    if let (Some(last), false) = (curves.last(), closed) {
        places.push((curves.len() as f64, last.p3));
    }

    places
}

/// `curves` up to where the round end of the line covers all that comes after: the middle of ink that is cut off straight
/// goes on toward the cut, and the line would get narrow there.
fn without_covered_end(mut curves: Vec<CubicBez>, reach: &Reach) -> Vec<CubicBez> {
    let places: Vec<(f64, Point, f64)> = places_on(&curves, false).into_iter().map(|(at, point)| (at, point, reach.at(point))).collect();
    let covers = |(index, &(_, point, half)): (usize, &(f64, Point, f64))| {
        places[index + 1..].iter().all(|&(_, other, own)| point.distance(other) + own <= half + WIDTH_TOLERANCE)
    };
    // The first place is left, so that a dot stays a line.
    if let Some(end) = places.iter().enumerate().skip(1).position(covers).map(|index| places[index + 1].0) {
        let last = (end.ceil() as usize - 1).min(curves.len() - 1);
        curves.truncate(last + 1);
        curves[last] = curves[last].subsegment(0.0..end - last as f64);
    }

    curves
}

/// `values` without the steps that pixels make, each the mean of those around it.
fn evened(values: &[f64], closed: bool) -> Vec<f64> {
    let count = values.len() as isize;
    (0..count)
        .map(|index| {
            // Toward an end that is open fewer count, so that it stays as pointed as it is.
            let room = if closed { EVENED.min((count - 1) / 2) } else { EVENED.min(index).min(count - 1 - index) };
            (-room..=room).map(|away| values[(index + away).rem_euclid(count) as usize]).sum::<f64>() / (2 * room + 1) as f64
        })
        .collect()
}

/// Those of `marks` that straight lines between them pass the others by no more than `tolerance` with; none if all are one.
fn plainest(marks: &[(f64, f64)], tolerance: f64) -> Vec<(f64, f64)> {
    if marks.iter().all(|&(_, share)| share >= 1.0 - tolerance) {
        return vec![];
    }

    let mut kept = vec![false; marks.len()];
    let mut spans = vec![(0, marks.len() - 1)];
    while let Some((from, to)) = spans.pop() {
        (kept[from], kept[to]) = (true, true);
        let (a, b) = (marks[from], marks[to]);
        let off = |index: usize| (a.1 + (b.1 - a.1) * (marks[index].0 - a.0) / (b.0 - a.0) - marks[index].1).abs();
        if let Some(worst) = (from + 1..to).max_by(|&one, &other| off(one).total_cmp(&off(other))).filter(|&index| off(index) > tolerance) {
            spans.extend([(from, worst), (worst, to)]);
        }
    }

    marks.iter().zip(kept).filter(|(_, kept)| *kept).map(|(mark, _)| *mark).collect()
}

fn closed_line(line: FittedGeom) -> Option<TracedLine> {
    let curves = curves_of(&line.into_closed_subpath().commands);
    (curves.len() > 1).then_some(TracedLine { closed: true, curves, widths: vec![] })
}

fn curves_of(commands: &[PathCmd]) -> Vec<CubicBez> {
    let place = |point: PointF64| Point::new(point.x, point.y);
    let (mut first, mut from) = (Point::ZERO, Point::ZERO);
    let mut curves = vec![];
    for command in commands {
        let curve = match *command {
            PathCmd::MoveTo(to) => {
                (first, from) = (place(to), place(to));
                continue;
            }
            PathCmd::LineTo(to) => CubicBez::new(from, from, place(to), place(to)),
            PathCmd::CubicTo(out, into, to) => CubicBez::new(from, place(out), place(into), place(to)),
            PathCmd::Close => CubicBez::new(from, from, first, first),
        };
        // A line that closes where it already is goes nowhere.
        if curve.p0 != curve.p3 || !matches!(command, PathCmd::Close | PathCmd::LineTo(_)) {
            curves.push(curve);
        }

        from = curve.p3;
    }

    curves
}

/// The value in the middle of all, of how many times there is each.
fn middle(counts: &[u32; 256]) -> Option<usize> {
    let all: u32 = counts.iter().sum();
    let mut below = 0;
    counts.iter().position(|count| {
        below += count;
        below * 2 > all
    })
}

/// As VTracer tells ink from paper.
fn intensity(p: &[u8]) -> u32 {
    (u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2])) / 3
}

/// How far a curve may be from the edge that pixels make, in pixels: about as much as those steps are.
const TOLERANCE: f64 = 0.6;
/// The side of the smallest square that is a shape of its own, in pixels.
const SMALLEST_SIDE: usize = 4;
/// How much the noise of a compressed picture changes a color.
const NOISE: i32 = 8;
/// How far apart the width of a line is looked at, and how far off a drawn one may be, in pixels.
const WIDTH_STEP: f64 = 2.0;
const WIDTH_TOLERANCE: f64 = 0.4;
/// How many places before and after one its width is evened with.
const EVENED: isize = 3;
