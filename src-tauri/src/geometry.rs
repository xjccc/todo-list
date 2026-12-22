#[derive(Clone, Copy)]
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

#[cfg(test)]
mod tests {
    use super::*;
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
