//! Draws the icon: one bar for each tool, as full as the limit of the account in use that runs out first.

use crate::view::{FULL_PCT, View};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Bar {
    Used(i64),
    SignIn,
    Unknown,
}

pub fn bars(view: &View) -> Vec<Bar> {
    view.tools
        .iter()
        .map(|tool| match tool.active() {
            Some(a) if a.sign_in => Bar::SignIn,
            Some(a) => a.top.as_ref().map_or(Bar::Unknown, |t| Bar::Used(t.pct)),
            None => Bar::Unknown,
        })
        .collect()
}

/// RGBA pixels of a square. `light` is for a light taskbar, `old` for numbers that could not be checked.
pub fn draw(bars: &[Bar], size: usize, light: bool, old: bool) -> Vec<u8> {
    let color = |dark: [u8; 4], bright: [u8; 4]| if light { bright } else { dark };
    let track = color([255, 255, 255, 84], [0, 0, 0, 58]);
    let good = color([0x62, 0xd3, 0x94, 255], [0x1f, 0x8c, 0x53, 255]);
    let warn = color([0xf2, 0xb6, 0x32, 255], [0xc7, 0x85, 0x00, 255]);
    let bad = color([0xff, 0x62, 0x59, 255], [0xd2, 0x2c, 0x20, 255]);
    let gray = color([0xb8, 0xbd, 0xba, 255], [0x6b, 0x72, 0x6e, 255]);

    let bars = if bars.is_empty() { &[Bar::Unknown; 3][..] } else { &bars[..bars.len().min(5)] };
    let gap = (size as f32 * 0.12).round().max(1.0) as usize;
    let width = ((size - gap * (bars.len() - 1)) / bars.len()).min(size * 2 / 5);
    let start = (size - width * bars.len() - gap * (bars.len() - 1)) / 2;
    let mut pixels = vec![0u8; size * size * 4];
    for (i, bar) in bars.iter().enumerate() {
        let left = start + i * (width + gap);
        for y in 0..size {
            let from_bottom = size - y;
            let paint = match bar {
                // An exclamation mark.
                Bar::SignIn => {
                    let (dot, stem) = (size * 22 / 100, size * 36 / 100);
                    (from_bottom <= dot || from_bottom > stem).then_some(bad)
                }
                Bar::Unknown => Some(track),
                Bar::Used(pct) => {
                    let full = ((*pct as f32 / 100.0 * size as f32).round() as usize).max(usize::from(*pct > 0));
                    Some(match pct {
                        _ if from_bottom > full => track,
                        _ if old => gray,
                        FULL_PCT.. => bad,
                        50.. => warn,
                        _ => good,
                    })
                }
            };
            let Some([r, g, b, a]) = paint else { continue };
            for x in 0..width {
                // Softer corners, once there are enough pixels for them.
                let corner = size >= 20 && (x == 0 || x == width - 1) && (y == 0 || y == size - 1);
                let at = (y * size + left + x) * 4;
                pixels[at..at + 4].copy_from_slice(&[r, g, b, if corner { a / 3 } else { a }]);
            }
        }
    }
    pixels
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(pixels: &[u8], size: usize, x: usize) -> Vec<[u8; 4]> {
        (0..size).map(|y| pixels[(y * size + x) * 4..][..4].try_into().unwrap()).collect()
    }

    #[test]
    fn bars_are_as_full_as_the_limits() {
        let pixels = draw(&[Bar::Used(50), Bar::Used(100), Bar::Used(0)], 16, false, false);
        let filled = |x| column(&pixels, 16, x).iter().filter(|p| p[3] == 255).count();
        assert_eq!((filled(0), filled(6), filled(12)), (8, 16, 0));
        assert_eq!(column(&pixels, 16, 4)[15], [0; 4], "a gap between the bars");
    }

    #[test]
    fn every_size_and_number_of_tools_fits() {
        for size in [16, 20, 24, 28, 32, 40, 48, 64] {
            for count in 0..7 {
                assert_eq!(draw(&vec![Bar::Used(70); count], size, true, false).len(), size * size * 4);
                draw(&vec![Bar::SignIn; count], size, false, true);
            }
        }
    }
}
