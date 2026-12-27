//! 桌宠拓展玩法纯逻辑模块（桌面散步、定时睡眠、点戳连击与拖拽物理反馈）。

/// 角色水平朝向（-1 向左，1 向右）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WalkDirection {
    Left,
    Right,
}

impl WalkDirection {
    pub fn sign(self) -> i32 {
        match self {
            Self::Left => -1,
            Self::Right => 1,
        }
    }
}

/// 单次散步计划。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WalkPlan {
    pub direction: WalkDirection,
    pub duration_ms: u64,
    /// 每 50ms tick 的水平逻辑像素步长。
    pub step_px: i32,
}

/// 显示器四边碰撞标志。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct BoundaryHits {
    pub hit_left: bool,
    pub hit_right: bool,
    pub hit_top: bool,
    pub hit_bottom: bool,
}

/// 惯性滑行速度矢量（物理像素/帧）。
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Velocity2D {
    pub vx: f64,
    pub vy: f64,
}

/// 惯性步进结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InertiaStepResult {
    pub dx: i32,
    pub dy: i32,
    pub next: Velocity2D,
    pub active: bool,
    pub bounced: bool,
}

/// 点戳记录与连击反馈。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PokeResult {
    pub combo_count: usize,
    pub is_combo: bool,
    pub tilt_deg: f64,
}

/// 物理瞬态动画类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhysicsPulse {
    None,
    Poke,
    Combo,
    Land,
}

/// 当前帧的 2D 变换参数（用于渲染镜像、拖拽倾斜、点戳挤压与落地回弹）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VisualTransform {
    pub flip_x: bool,
    pub scale_x: f64,
    pub scale_y: f64,
    pub tilt_deg: f64,
    pub offset_y_px: f64,
}

impl Default for VisualTransform {
    fn default() -> Self {
        Self {
            flip_x: false,
            scale_x: 1.0,
            scale_y: 1.0,
            tilt_deg: 0.0,
            offset_y_px: 0.0,
        }
    }
}

impl VisualTransform {
    pub fn is_identity(&self) -> bool {
        !self.flip_x
            && (self.scale_x - 1.0).abs() < 0.001
            && (self.scale_y - 1.0).abs() < 0.001
            && self.tilt_deg.abs() < 0.05
            && self.offset_y_px.abs() < 0.2
    }
}

/// 生成下一次散步等待间隔（12s ~ 24s）。
pub fn next_walk_idle_delay_ms(rng: f64) -> u64 {
    12_000 + (rng.clamp(0.0, 0.9999) * 12_000.0) as u64
}

/// 生成一次随机桌面散步计划（方向、时长 3.5s ~ 7.5s、步长 3 ~ 5px）。
pub fn create_walk_plan(preferred: Option<WalkDirection>, rng: f64) -> WalkPlan {
    let r = rng.clamp(0.0, 0.9999);
    let direction = preferred.unwrap_or(if r < 0.5 {
        WalkDirection::Left
    } else {
        WalkDirection::Right
    });
    let duration_ms = 3_500 + (r * 4_000.0) as u64;
    let step_px = 3 + (r * 3.0) as i32;
    WalkPlan {
        direction,
        duration_ms,
        step_px,
    }
}

/// 散步撞边时计算下一方向；`turned == true` 表示撞边掉头。
pub fn resolve_walk_direction_after_step(
    current: WalkDirection,
    hits: BoundaryHits,
) -> (WalkDirection, bool) {
    if current == WalkDirection::Left && hits.hit_left {
        return (WalkDirection::Right, true);
    }
    if current == WalkDirection::Right && hits.hit_right {
        return (WalkDirection::Left, true);
    }
    (current, false)
}

/// 计算定时自动睡眠剩余毫秒数；`None` 表示功能关闭（`sleep_after_minutes == 0`）。
pub fn remaining_ms_until_sleep(
    sleep_after_minutes: u32,
    last_activity_ms: u64,
    now_ms: u64,
) -> Option<u64> {
    if sleep_after_minutes == 0 {
        return None;
    }
    let threshold_ms = (sleep_after_minutes as u64).saturating_mul(60_000);
    let elapsed = now_ms.saturating_sub(last_activity_ms);
    Some(threshold_ms.saturating_sub(elapsed))
}

/// 根据拖拽水平速度计算角色倾斜角（度，钳制在 `-18..=18`）。
pub fn compute_drag_tilt_deg(vx: f64) -> f64 {
    if !vx.is_finite() || vx.abs() < 0.5 {
        return 0.0;
    }
    let raw = -vx * 0.65;
    ((raw * 10.0).round() / 10.0).clamp(-18.0, 18.0)
}

/// 判断松手速度是否足够触发惯性滑行。
pub fn should_start_throw_inertia(velocity: Velocity2D) -> bool {
    velocity.vx.hypot(velocity.vy) >= 4.5
}

/// 执行一帧拖拽松手后的惯性滑行与撞边反弹计算。
pub fn step_throw_inertia(velocity: Velocity2D, hits: BoundaryHits) -> InertiaStepResult {
    let friction = 0.86;
    let restitution = 0.45;
    let stop_speed = 0.7;

    let mut next_vx = velocity.vx * friction;
    let mut next_vy = velocity.vy * friction;
    let mut bounced = false;

    if (hits.hit_left && next_vx < 0.0) || (hits.hit_right && next_vx > 0.0) {
        next_vx = -next_vx * restitution;
        bounced = true;
    }
    if (hits.hit_top && next_vy < 0.0) || (hits.hit_bottom && next_vy > 0.0) {
        next_vy = -next_vy * restitution;
        bounced = true;
    }

    let dx = velocity.vx.round() as i32;
    let dy = velocity.vy.round() as i32;
    let active = next_vx.hypot(next_vy) >= stop_speed;

    InertiaStepResult {
        dx,
        dy,
        next: if active {
            Velocity2D {
                vx: next_vx,
                vy: next_vy,
            }
        } else {
            Velocity2D::default()
        },
        active,
        bounced,
    }
}

/// 计算物理瞬态动画（点戳 / 连击 / 落地）在进度 `t ∈ [0, 1]` 的缩放、倾斜与位移。
pub fn sample_pulse_transform(pulse: PhysicsPulse, t: f64, poke_tilt_deg: f64) -> (f64, f64, f64, f64) {
    let p = t.clamp(0.0, 1.0);
    match pulse {
        PhysicsPulse::None => (1.0, 1.0, 0.0, 0.0),
        PhysicsPulse::Poke => {
            if p < 0.3 {
                let u = p / 0.3;
                (lerp(1.0, 1.11, u), lerp(1.0, 0.87, u), lerp(0.0, poke_tilt_deg, u), 0.0)
            } else if p < 0.65 {
                let u = (p - 0.3) / 0.35;
                (
                    lerp(1.11, 0.96, u),
                    lerp(0.87, 1.05, u),
                    lerp(poke_tilt_deg, poke_tilt_deg * -0.35, u),
                    0.0,
                )
            } else {
                let u = (p - 0.65) / 0.35;
                (
                    lerp(0.96, 1.0, u),
                    lerp(1.05, 1.0, u),
                    lerp(poke_tilt_deg * -0.35, 0.0, u),
                    0.0,
                )
            }
        }
        PhysicsPulse::Combo => {
            if p < 0.2 {
                let u = p / 0.2;
                (lerp(1.0, 1.14, u), lerp(1.0, 0.84, u), lerp(0.0, poke_tilt_deg, u), 0.0)
            } else if p < 0.45 {
                let u = (p - 0.2) / 0.25;
                (
                    lerp(1.14, 0.94, u),
                    lerp(0.84, 1.08, u),
                    lerp(poke_tilt_deg, poke_tilt_deg * -0.9, u),
                    0.0,
                )
            } else if p < 0.7 {
                let u = (p - 0.45) / 0.25;
                (
                    lerp(0.94, 1.06, u),
                    lerp(1.08, 0.94, u),
                    lerp(poke_tilt_deg * -0.9, poke_tilt_deg * 0.5, u),
                    0.0,
                )
            } else {
                let u = (p - 0.7) / 0.3;
                (
                    lerp(1.06, 1.0, u),
                    lerp(0.94, 1.0, u),
                    lerp(poke_tilt_deg * 0.5, 0.0, u),
                    0.0,
                )
            }
        }
        PhysicsPulse::Land => {
            if p < 0.38 {
                let u = p / 0.38;
                (lerp(1.03, 1.1, u), lerp(0.97, 0.88, u), 0.0, lerp(-4.0, 2.0, u))
            } else if p < 0.72 {
                let u = (p - 0.38) / 0.34;
                (lerp(1.1, 0.97, u), lerp(0.88, 1.04, u), 0.0, lerp(2.0, -1.0, u))
            } else {
                let u = (p - 0.72) / 0.28;
                (lerp(0.97, 1.0, u), lerp(1.04, 1.0, u), 0.0, lerp(-1.0, 0.0, u))
            }
        }
    }
}

#[inline]
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// 追踪短时间内的连续点戳（连击）并计算瞬时偏斜反馈。
pub struct PokeComboTracker {
    window_ms: u64,
    combo_threshold: usize,
    timestamps: Vec<u64>,
}

impl PokeComboTracker {
    pub fn new(window_ms: u64, combo_threshold: usize) -> Self {
        Self {
            window_ms,
            combo_threshold,
            timestamps: Vec::new(),
        }
    }

    /// 记录一次点戳；`normalized_offset_x ∈ [-1, 1]` 表示相对角色中心的水平偏移。
    pub fn record(&mut self, now_ms: u64, normalized_offset_x: f64) -> PokeResult {
        let cutoff = now_ms.saturating_sub(self.window_ms);
        self.timestamps.retain(|&t| t >= cutoff);
        self.timestamps.push(now_ms);

        let clamped_offset = normalized_offset_x.clamp(-1.0, 1.0);
        let combo_count = self.timestamps.len();
        let is_combo = combo_count >= self.combo_threshold;
        let amplitude = if is_combo { 11.0 } else { 7.0 };
        let tilt_deg = (-clamped_offset * amplitude * 10.0).round() / 10.0;

        PokeResult {
            combo_count,
            is_combo,
            tilt_deg,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walk_direction_and_sleep_timing() {
        let plan = create_walk_plan(None, 0.2);
        assert_eq!(plan.direction, WalkDirection::Left);
        assert!((3_500..=7_500).contains(&plan.duration_ms));

        assert_eq!(
            resolve_walk_direction_after_step(
                WalkDirection::Left,
                BoundaryHits {
                    hit_left: true,
                    ..Default::default()
                }
            ),
            (WalkDirection::Right, true)
        );
        assert_eq!(
            resolve_walk_direction_after_step(WalkDirection::Right, BoundaryHits::default()),
            (WalkDirection::Right, false)
        );

        assert_eq!(remaining_ms_until_sleep(0, 1000, 999_999), None);
        assert_eq!(remaining_ms_until_sleep(5, 0, 120_000), Some(180_000));
        assert_eq!(remaining_ms_until_sleep(5, 0, 400_000), Some(0));
    }

    #[test]
    fn drag_tilt_inertia_and_poke_combo() {
        assert_eq!(compute_drag_tilt_deg(0.1), 0.0);
        assert_eq!(compute_drag_tilt_deg(100.0), -18.0);
        assert_eq!(compute_drag_tilt_deg(-100.0), 18.0);

        assert!(!should_start_throw_inertia(Velocity2D { vx: 1.0, vy: 1.0 }));
        assert!(should_start_throw_inertia(Velocity2D { vx: 6.0, vy: 0.0 }));

        let bounced = step_throw_inertia(
            Velocity2D { vx: 20.0, vy: 0.0 },
            BoundaryHits {
                hit_right: true,
                ..Default::default()
            },
        );
        assert!(bounced.bounced);
        assert!(bounced.next.vx < 0.0);
        assert!(bounced.active);

        let stopped = step_throw_inertia(
            Velocity2D { vx: 0.4, vy: 0.2 },
            BoundaryHits::default(),
        );
        assert!(!stopped.active);

        let mut tracker = PokeComboTracker::new(2_500, 3);
        assert!(!tracker.record(1_000, -1.0).is_combo);
        assert!(!tracker.record(1_500, 1.0).is_combo);
        let third = tracker.record(2_000, -1.0);
        assert!(third.is_combo);
        assert_eq!(third.combo_count, 3);
        assert!(third.tilt_deg > 0.0);
    }
}
