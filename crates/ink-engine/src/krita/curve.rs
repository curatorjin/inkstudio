//! `KisCubicCurve`: natural cubic spline through the control points, broken at corners.

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CurvePoint {
    pub x: f64,
    pub y: f64,
    pub corner: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CubicCurve {
    pts: Vec<CurvePoint>,
    /// Second derivative at every point, for the interval on its left and on its right.
    m: Vec<[f64; 2]>,
}

impl CubicCurve {
    pub fn identity() -> Self {
        Self::from_points(vec![
            CurvePoint { x: 0.0, y: 0.0, corner: false },
            CurvePoint { x: 1.0, y: 1.0, corner: false },
        ])
    }

    pub fn parse(s: &str) -> Self {
        let mut pts = Vec::new();
        for entry in s.split(';').filter(|e| !e.trim().is_empty()) {
            let mut it = entry.split(',').map(str::trim).filter(|e| !e.is_empty());
            let (Some(x), Some(y)) = (
                it.next().and_then(|v| v.parse::<f64>().ok()),
                it.next().and_then(|v| v.parse::<f64>().ok()),
            ) else {
                return Self::identity();
            };
            if !x.is_finite() || !y.is_finite() {
                return Self::identity();
            }
            pts.push(CurvePoint { x, y, corner: it.any(|e| e == "is_corner") });
        }
        if pts.is_empty() {
            return Self::identity();
        }
        Self::from_points(pts)
    }

    pub fn from_points(pts: Vec<CurvePoint>) -> Self {
        let n = pts.len();
        let mut m = vec![[0.0; 2]; n];
        // Every run between corners is a natural spline of its own.
        let mut start = 0;
        while start + 1 < n {
            let mut end = start + 1;
            while end + 1 < n && !pts[end].corner {
                end += 1;
            }
            let run = natural_second_derivatives(&pts[start..=end]);
            for (k, v) in run.into_iter().enumerate() {
                if k > 0 {
                    m[start + k][0] = v;
                }
                if start + k < end {
                    m[start + k][1] = v;
                }
            }
            start = end;
        }
        Self { pts, m }
    }

    pub fn is_identity(&self) -> bool {
        let (a, b) = (self.pts[0], self.pts[self.pts.len() - 1]);
        a.x == 0.0
            && a.y == 0.0
            && b.x == 1.0
            && b.y == 1.0
            && self.pts.iter().all(|p| (p.x - p.y).abs() <= 1e-12 * p.x.abs().min(p.y.abs()).max(1e-300))
    }

    pub fn value(&self, x: f64) -> f64 {
        let n = self.pts.len();
        if n == 1 {
            return self.pts[0].y.clamp(0.0, 1.0);
        }
        let x = x.max(self.pts[0].x).min(self.pts[n - 1].x);
        let mut i = 0;
        while i + 2 < n && x >= self.pts[i + 1].x {
            i += 1;
        }
        let (p, q) = (self.pts[i], self.pts[i + 1]);
        let h = q.x - p.x;
        if h <= 0.0 {
            return q.y.clamp(0.0, 1.0);
        }
        let (mp, mq) = (self.m[i][1], self.m[i + 1][0]);
        let t = x - p.x;
        let b = (q.y - p.y) / h - h * (2.0 * mp + mq) / 6.0;
        let y = p.y + t * (b + t * (mp / 2.0 + t * (mq - mp) / (6.0 * h)));
        if y.is_nan() { 0.0 } else { y.clamp(0.0, 1.0) }
    }

    /// `floatTransfer(size)`.
    pub fn table(&self, size: usize) -> Vec<f64> {
        let end = 1.0 / (size as f64 - 1.0);
        (0..size).map(|i| self.value(i as f64 * end)).collect()
    }

    /// The curve of a "soft" tip after the Softness option scaled its middle points.
    pub fn softened(&self, softness: f64) -> Self {
        let mut pts = self.pts.clone();
        let n = pts.len();
        if n == 2 {
            pts.insert(
                1,
                CurvePoint {
                    x: (pts[0].x + pts[1].x) * 0.5,
                    y: ((pts[0].y + pts[1].y) * 0.5 * softness).clamp(0.0, 1.0),
                    corner: false,
                },
            );
        } else if n > 2 {
            for p in &mut pts[1..n - 1] {
                p.y = (p.y * softness).clamp(0.0, 1.0);
            }
        }
        Self::from_points(pts)
    }
}

/// `KisCubicCurve::interpolateLinear`.
pub fn lookup(v: f64, table: &[f64]) -> f64 {
    let max = (table.len() - 1) as f64;
    let x = (max * v).clamp(0.0, max);
    let (lo, hi) = (x.floor(), x.ceil());
    let t = x - lo;
    let r = if t < 1e-6 {
        table[lo as usize]
    } else if t > 1.0 - 1e-6 {
        table[hi as usize]
    } else {
        table[lo as usize] + t * (table[hi as usize] - table[lo as usize])
    };
    if v < 0.0 { -r.abs() } else { r.abs() }
}

fn natural_second_derivatives(p: &[CurvePoint]) -> Vec<f64> {
    let n = p.len();
    let mut m = vec![0.0; n];
    if n < 3 {
        return m;
    }
    // Thomas algorithm for the interior points.
    let mut c = vec![0.0; n];
    let mut d = vec![0.0; n];
    for i in 1..n - 1 {
        let h0 = (p[i].x - p[i - 1].x).max(1e-12);
        let h1 = (p[i + 1].x - p[i].x).max(1e-12);
        let rhs = 6.0 * ((p[i + 1].y - p[i].y) / h1 - (p[i].y - p[i - 1].y) / h0);
        let den = 2.0 * (h0 + h1) - h0 * c[i - 1];
        c[i] = h1 / den;
        d[i] = (rhs - h0 * d[i - 1]) / den;
    }
    for i in (1..n - 1).rev() {
        m[i] = d[i] - c[i] * m[i + 1];
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curve_passes_through_points_and_clamps() {
        let c = CubicCurve::parse("0,0;0.3,0.7;1,1;");
        assert!((c.value(0.3) - 0.7).abs() < 1e-9);
        assert!(!c.is_identity());
        assert!(CubicCurve::parse("0,0;1,1;").is_identity());
        assert_eq!(CubicCurve::parse("garbage"), CubicCurve::identity());
        assert_eq!(c.value(-5.0), 0.0);
        let k = CubicCurve::parse("0,0;0.5,1,is_corner;1,0;");
        assert!((k.value(0.25) - 0.5).abs() < 1e-9);
    }
}
