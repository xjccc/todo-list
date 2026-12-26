#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub fn intersect(width: u32, height: u32, x: i32, y: i32, monitor: Bounds) -> bool {
    let left = i64::from(x).max(i64::from(monitor.x));
    let top = i64::from(y).max(i64::from(monitor.y));
    let right =
        (i64::from(x) + i64::from(width)).min(i64::from(monitor.x) + i64::from(monitor.width));
    let bottom =
        (i64::from(y) + i64::from(height)).min(i64::from(monitor.y) + i64::from(monitor.height));
    right - left >= 80 && bottom - top >= 80
}

pub fn clamp_window(bounds: Bounds, monitor: Bounds) -> Bounds {
    let width = bounds.width.min(monitor.width);
    let height = bounds.height.min(monitor.height);
    let x_max = i64::from(monitor.x) + i64::from(monitor.width - width);
    let y_max = i64::from(monitor.y) + i64::from(monitor.height - height);
    Bounds {
        x: i64::from(bounds.x).clamp(i64::from(monitor.x), x_max) as i32,
        y: i64::from(bounds.y).clamp(i64::from(monitor.y), y_max) as i32,
        width,
        height,
    }
}

// Compare the outer frame to the work area before applying the visual inset.
// On a tie prefer a side, keeping the window at its current height.
pub fn nearest_edge(bounds: Bounds, area: Bounds, inset: u32) -> Bounds {
    let frame = clamp_window(bounds, area);
    let left = frame.x.abs_diff(area.x);
    let top = frame.y.abs_diff(area.y);
    let right = area.width - frame.width - left;
    let bottom = area.height - frame.height - top;
    let corner = nearest_corner(frame, area, inset);
    if left.min(right) <= top.min(bottom) {
        Bounds {
            x: corner.x,
            ..frame
        }
    } else {
        Bounds {
            y: corner.y,
            ..frame
        }
    }
}

// Coordinates and work-area bounds are physical pixels. Clamp before corner
// calculations so negative monitor origins and mixed DPI cannot strand a window.
pub fn nearest_corner(bounds: Bounds, area: Bounds, inset: u32) -> Bounds {
    let clamped = clamp_window(bounds, area);
    let x_space = area.width - clamped.width;
    let y_space = area.height - clamped.height;
    let x_inset = inset.min(x_space / 2);
    let y_inset = inset.min(y_space / 2);
    let left = i64::from(area.x) + i64::from(x_inset);
    let right = i64::from(area.x) + i64::from(x_space - x_inset);
    let top = i64::from(area.y) + i64::from(y_inset);
    let bottom = i64::from(area.y) + i64::from(y_space - y_inset);
    let x = i64::from(clamped.x);
    let y = i64::from(clamped.y);
    Bounds {
        x: if (x - left).abs() <= (x - right).abs() {
            left
        } else {
            right
        } as i32,
        y: if (y - top).abs() <= (y - bottom).abs() {
            top
        } else {
            bottom
        } as i32,
        ..clamped
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn corner_with_negative_origin_and_work_area() {
        let area = Bounds {
            x: -1920,
            y: 36,
            width: 1920,
            height: 1044,
        };
        let current = Bounds {
            x: -150,
            y: 963,
            width: 480,
            height: 270,
        };
        assert_eq!(
            nearest_corner(current, area, 12),
            Bounds {
                x: -492,
                y: 798,
                width: 480,
                height: 270
            }
        );
        let small = Bounds {
            x: 0,
            y: 24,
            width: 300,
            height: 140,
        };
        assert_eq!(nearest_corner(current, small, 8), small);
    }
    #[test]
    fn disconnected_monitor_clamps_to_work_area() {
        let screen = Bounds {
            x: 0,
            y: 24,
            width: 1440,
            height: 876,
        };
        let former = Bounds {
            x: 1600,
            y: -300,
            width: 720,
            height: 920,
        };
        assert!(!intersect(
            former.width,
            former.height,
            former.x,
            former.y,
            screen
        ));
        let recovered = clamp_window(former, screen);
        assert_eq!(
            (recovered.x, recovered.y, recovered.width, recovered.height),
            (720, 24, 720, 876)
        );
        let negative = Bounds {
            x: -800,
            y: 40,
            width: 360,
            height: 460,
        };
        let second = Bounds {
            x: -1000,
            y: 0,
            width: 1000,
            height: 900,
        };
        assert!(intersect(
            negative.width,
            negative.height,
            negative.x,
            negative.y,
            second
        ));
        assert_eq!(clamp_window(negative, second).x, -800);
    }
}
