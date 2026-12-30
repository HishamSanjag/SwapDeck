//! Draws the icon in the size that Windows asks for. Every shape is described on a square of 20 units.

use crate::options::{IconStyle, Options};
use crate::view::{FULL_PCT, View};
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Level {
    Used(i64),
    SignIn,
    Unknown,
}

/// One level for each tool that is shown.
pub fn levels(view: &View, options: &Options) -> Vec<Level> {
    options
        .tools(view)
        .map(|tool| match tool.active() {
            Some(a) if a.sign_in => Level::SignIn,
            Some(a) => options.limit_of(a).map_or(Level::Unknown, |l| Level::Used(l.pct)),
            None => Level::Unknown,
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub levels: Vec<Level>,
    pub style: IconStyle,
    pub size: usize,
    /// For a light taskbar.
    pub light: bool,
    /// The numbers could not be checked for a while.
    pub old: bool,
}

type Color = [u8; 4];

/// Samples per pixel in each direction, for smooth edges.
const SAMPLES: usize = 8;

struct Canvas {
    size: usize,
    /// Color multiplied by its opacity, and the opacity.
    pixels: Vec<[f32; 4]>,
}

impl Canvas {
    fn new(size: usize) -> Self {
        Canvas { size, pixels: vec![[0.0; 4]; size * size] }
    }

    fn blend(&mut self, index: usize, color: Color, cover: f32) {
        let a = f32::from(color[3]) / 255.0 * cover;
        let pixel = &mut self.pixels[index];
        for (i, value) in pixel.iter_mut().enumerate() {
            let own = if i == 3 { 1.0 } else { f32::from(color[i]) / 255.0 };
            *value = own * a + *value * (1.0 - a);
        }
    }

    fn fill(&mut self, color: Color, inside: impl Fn(f32, f32) -> bool) {
        let step = 20.0 / (self.size * SAMPLES) as f32;
        for index in 0..self.pixels.len() {
            let (px, py) = (index % self.size * SAMPLES, index / self.size * SAMPLES);
            let hits = (0..SAMPLES * SAMPLES)
                .filter(|s| inside(((px + s % SAMPLES) as f32 + 0.5) * step, ((py + s / SAMPLES) as f32 + 0.5) * step))
                .count();
            if hits > 0 {
                self.blend(index, color, hits as f32 / (SAMPLES * SAMPLES) as f32);
            }
        }
    }

    fn block(&mut self, color: Color, [x, y, w, h]: [f32; 4], radius: f32) {
        let r = radius.min(w / 2.0).min(h / 2.0);
        self.fill(color, |px, py| {
            let (dx, dy) = ((px - x - w / 2.0).abs() - w / 2.0 + r, (py - y - h / 2.0).abs() - h / 2.0 + r);
            if dx > 0.0 && dy > 0.0 { dx * dx + dy * dy <= r * r } else { dx <= r && dy <= r }
        });
    }

    /// A part of a ring around the middle, from the top on, with round ends.
    fn arc(&mut self, color: Color, radius: f32, width: f32, part: f32) {
        let end = part * std::f32::consts::TAU;
        let ends = [(10.0, 10.0 - radius), (10.0 + radius * end.sin(), 10.0 - radius * end.cos())];
        self.fill(color, |x, y| {
            let (dx, dy) = (x - 10.0, y - 10.0);
            let on_ring = (dx.hypot(dy) - radius).abs() <= width / 2.0;
            (on_ring && (part >= 1.0 || dx.atan2(-dy).rem_euclid(std::f32::consts::TAU) <= end))
                || (part < 1.0 && ends.iter().any(|(ex, ey)| (x - ex).hypot(y - ey) <= width / 2.0))
        });
    }

    /// Puts the logo into a square whose top left corner is at x and y.
    fn logo(&mut self, x: f32, y: f32, side: f32) {
        let (width, rgba) = logo();
        let scale = self.size as f32 / 20.0;
        for index in 0..self.pixels.len() {
            // The part of the logo that lies under this pixel.
            let left = (index % self.size) as f32 / scale - x;
            let top = (index / self.size) as f32 / scale - y;
            let at = |v: f32| ((v / side * width as f32).round().max(0.0) as usize).min(width);
            let (from_x, to_x, from_y, to_y) = (at(left), at(left + 1.0 / scale), at(top), at(top + 1.0 / scale));
            let whole = (width as f32 / side / scale).powi(2);
            let mut sum = [0.0f32; 4];
            for (row, column) in (from_y..to_y).flat_map(|r| (from_x..to_x).map(move |c| (r, c))) {
                let p = &rgba[(row * width + column) * 4..][..4];
                let a = f32::from(p[3]) / 255.0;
                for i in 0..3 {
                    sum[i] += f32::from(p[i]) * a;
                }
                sum[3] += a;
            }
            if sum[3] > 0.0 {
                let color = [0, 1, 2].map(|i| (sum[i] / sum[3]).round() as u8);
                self.blend(index, [color[0], color[1], color[2], 255], (sum[3] / whole).min(1.0));
            }
        }
    }

    /// As large as fits, in the middle. False if Windows has no font for it.
    fn text(&mut self, color: Color, text: &str) -> bool {
        let Some(font) = font() else { return false };
        let size = self.size as f32;
        let width = |px: f32| text.chars().map(|c| font.metrics(c, px).advance_width).sum::<f32>();
        let wanted = size * 1.02;
        let px = wanted * (size * 1.04 / width(wanted)).min(1.0);
        let height = font.metrics('0', px).height as f32;
        let mut pen = (size - width(px)) / 2.0;
        let base = ((size + height) / 2.0).round();
        for c in text.chars() {
            let (metrics, cover) = font.rasterize(c, px);
            let left = (pen + metrics.xmin as f32).round() as i32;
            let top = base as i32 - metrics.height as i32 - metrics.ymin;
            for (i, value) in cover.iter().enumerate() {
                let (x, y) = (left + (i % metrics.width) as i32, top + (i / metrics.width) as i32);
                if (0..self.size as i32).contains(&x) && (0..self.size as i32).contains(&y) {
                    self.blend(y as usize * self.size + x as usize, color, f32::from(*value) / 255.0);
                }
            }
            pen += metrics.advance_width;
        }
        true
    }

    fn into_rgba(self) -> Vec<u8> {
        self.pixels
            .iter()
            .flat_map(|[r, g, b, a]| {
                let plain = |v: &f32| if *a > 0.0 { (v / a * 255.0).round() as u8 } else { 0 };
                [plain(r), plain(g), plain(b), (a * 255.0).round() as u8]
            })
            .collect()
    }
}

fn logo() -> (usize, &'static [u8]) {
    static LOGO: OnceLock<(usize, Vec<u8>)> = OnceLock::new();
    let (width, rgba) = LOGO.get_or_init(|| {
        let image = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")).expect("the logo is a valid picture");
        (image.width() as usize, image.rgba().to_vec())
    });
    (*width, rgba)
}

fn font() -> Option<&'static fontdue::Font> {
    static FONT: OnceLock<Option<fontdue::Font>> = OnceLock::new();
    FONT.get_or_init(|| {
        let fonts = std::path::PathBuf::from(std::env::var_os("WINDIR")?).join("Fonts");
        let bytes = ["seguisb.ttf", "segoeuib.ttf", "arialbd.ttf"].iter().find_map(|name| std::fs::read(fonts.join(name)).ok())?;
        fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).ok()
    })
    .as_ref()
}

struct Palette {
    track: Color,
    good: Color,
    warn: Color,
    bad: Color,
    gray: Color,
    ink: Color,
    old: bool,
}

impl Palette {
    fn new(light: bool, old: bool) -> Self {
        if light {
            Palette { track: [0, 0, 0, 50], good: [0x1f, 0x94, 0x57, 255], warn: [0xcb, 0x86, 0, 255], bad: [0xd2, 0x2c, 0x20, 255], gray: [0x6b, 0x72, 0x6e, 255], ink: [0x14, 0x20, 0x1a, 255], old }
        } else {
            Palette { track: [255, 255, 255, 72], good: [0x5f, 0xd1, 0x93, 255], warn: [0xf2, 0xb6, 0x32, 255], bad: [0xff, 0x62, 0x59, 255], gray: [0xb8, 0xbd, 0xba, 255], ink: [255, 255, 255, 255], old }
        }
    }

    fn of(&self, level: Level) -> Color {
        match level {
            Level::SignIn => self.bad,
            _ if self.old => self.gray,
            Level::Used(FULL_PCT..) => self.bad,
            Level::Used(50..) => self.warn,
            Level::Used(_) => self.good,
            Level::Unknown => self.track,
        }
    }
}

/// How much of a bar or ring is filled. Even an empty one keeps a start, so it looks like a meter.
fn part(level: Level, least: f32) -> f32 {
    match level {
        Level::Used(pct) => (pct as f32 / 100.0).clamp(least, 1.0),
        Level::SignIn => 1.0,
        Level::Unknown => 0.0,
    }
}

/// The tool that needs attention first.
fn worst(levels: &[Level]) -> Level {
    let weight = |level: &Level| match level {
        Level::SignIn => 1000,
        Level::Used(pct) => *pct,
        Level::Unknown => -1,
    };
    levels.iter().copied().max_by_key(weight).unwrap_or(Level::Unknown)
}

/// RGBA pixels of a square.
pub fn draw(look: &Look) -> Vec<u8> {
    let mut canvas = Canvas::new(look.size);
    let colors = Palette::new(look.light, look.old);
    let none = [Level::Unknown];
    let levels = if look.levels.is_empty() { &none[..] } else { &look.levels[..look.levels.len().min(4)] };
    match look.style {
        IconStyle::Logo => {
            canvas.logo(2.6, 0.0, 14.8);
            let gap = 1.4;
            let width = (20.0 - gap * (levels.len() - 1) as f32) / levels.len() as f32;
            for (i, level) in levels.iter().enumerate() {
                let x = i as f32 * (width + gap);
                canvas.block(colors.track, [x, 16.2, width, 3.8], 1.9);
                let filled = part(*level, 0.0) * width;
                if *level != Level::Unknown {
                    canvas.block(colors.of(*level), [x, 16.2, filled.max(2.2), 3.8], 1.9);
                }
            }
        }
        IconStyle::Gauge => gauge(&mut canvas, &colors, worst(levels)),
        IconStyle::Number => {
            let level = worst(levels);
            let text = match level {
                Level::Used(pct) => pct.to_string(),
                Level::SignIn => "!".into(),
                Level::Unknown => "–".into(),
            };
            let color = if level == Level::Unknown { colors.gray } else { colors.of(level) };
            if !canvas.text(color, &text) {
                gauge(&mut canvas, &colors, level);
            }
        }
        IconStyle::Rings => {
            let (width, radii): (f32, &[f32]) = match levels.len() {
                1 => (4.2, &[7.8]),
                2 => (3.2, &[8.3, 3.9]),
                _ => (2.4, &[8.75, 5.4, 2.1]),
            };
            for (level, radius) in levels.iter().zip(radii) {
                canvas.arc(colors.track, *radius, width, 1.0);
                if *level != Level::Unknown {
                    canvas.arc(colors.of(*level), *radius, width, part(*level, 0.06));
                }
            }
        }
        IconStyle::Bars => {
            let (width, gap) = [(8.0, 0.0), (7.0, 2.2), (5.2, 1.9), (3.8, 1.5)][levels.len() - 1];
            let start = (20.0 - width * levels.len() as f32 - gap * (levels.len() - 1) as f32) / 2.0;
            for (i, level) in levels.iter().enumerate() {
                let x = start + i as f32 * (width + gap);
                if *level == Level::SignIn {
                    // An exclamation mark.
                    canvas.block(colors.bad, [x, 1.0, width, 11.6], 1.8);
                    canvas.block(colors.bad, [x, 14.6, width, 4.4], 1.8);
                    continue;
                }
                canvas.block(colors.track, [x, 1.0, width, 18.0], 1.8);
                if *level != Level::Unknown {
                    let height = part(*level, 0.2) * 18.0;
                    canvas.block(colors.of(*level), [x, 19.0 - height, width, height], 1.8);
                }
            }
        }
    }
    canvas.into_rgba()
}

/// A ring around the two arrows of the logo.
fn gauge(canvas: &mut Canvas, colors: &Palette, level: Level) {
    canvas.arc(colors.track, 8.7, 2.6, 1.0);
    if level != Level::Unknown {
        canvas.arc(colors.of(level), 8.7, 2.6, part(level, 0.05));
    }
    for (y, from, to) in [(8.2, 6.4, 13.4), (11.8, 13.6, 6.6)] {
        let back = if to > from { -2.2 } else { 2.2 };
        let near = |x: f32, y: f32, [ax, ay, bx, by]: [f32; 4]| {
            let along = (((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax).powi(2) + (by - ay).powi(2))).clamp(0.0, 1.0);
            (x - ax - along * (bx - ax)).hypot(y - ay - along * (by - ay)) <= 0.85
        };
        canvas.fill(colors.ink, |px, py| [[from, y, to, y], [to + back, y - 2.2, to, y], [to + back, y + 2.2, to, y]].into_iter().any(|line| near(px, py, line)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STYLES: [IconStyle; 5] = [IconStyle::Logo, IconStyle::Gauge, IconStyle::Number, IconStyle::Rings, IconStyle::Bars];

    fn look(style: IconStyle, size: usize, levels: &[Level]) -> Look {
        Look { levels: levels.to_vec(), style, size, light: false, old: false }
    }

    #[test]
    fn bars_are_as_full_as_the_limits() {
        let pixels = draw(&look(IconStyle::Bars, 20, &[Level::Used(50), Level::Used(100), Level::Used(0)]));
        let filled = |x: usize| (0..20).filter(|y| pixels[(y * 20 + x) * 4 + 3] == 255).count();
        assert_eq!((filled(3), filled(10)), (9, 18));
        assert!((2..5).contains(&filled(17)), "an empty bar keeps a start");
    }

    #[test]
    fn full_and_empty_look_different_in_every_style() {
        for style in STYLES {
            assert_ne!(draw(&look(style, 20, &[Level::Used(97)])), draw(&look(style, 20, &[Level::Used(4)])), "{style:?}");
            assert_ne!(draw(&look(style, 20, &[Level::SignIn])), draw(&look(style, 20, &[Level::Used(4)])), "{style:?}");
        }
    }

    #[test]
    fn every_size_and_number_of_tools_fits() {
        for style in STYLES {
            for size in [16, 20, 24, 32, 48, 64] {
                for count in 0..6 {
                    for level in [Level::Used(0), Level::Used(100), Level::SignIn, Level::Unknown] {
                        assert_eq!(draw(&look(style, size, &vec![level; count])).len(), size * size * 4);
                    }
                }
            }
        }
    }

    /// Not a check: writes pictures of all icons to look at. SWAPDECK_ICONS is the folder.
    #[test]
    fn writes_pictures() {
        let Some(dir) = std::env::var_os("SWAPDECK_ICONS").map(std::path::PathBuf::from) else { return };
        use Level::{SignIn, Unknown, Used};
        let cases = [vec![Used(95), Used(1)], vec![Used(64), Used(57), Used(35)], vec![Used(22), Used(34), Used(16)], vec![Used(30)], vec![SignIn, Used(57), Used(20)], vec![Unknown, Used(100)]];
        for (s, style) in STYLES.into_iter().enumerate() {
            for (c, levels) in cases.iter().enumerate() {
                for size in [16, 20, 24, 32] {
                    for light in [false, true] {
                        std::fs::write(dir.join(format!("{s}-{c}-{size}-{}.rgba", u8::from(light))), draw(&Look { levels: levels.clone(), style, size, light, old: c == 5 })).unwrap();
                    }
                }
            }
        }
    }
}
