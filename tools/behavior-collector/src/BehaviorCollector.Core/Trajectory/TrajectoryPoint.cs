namespace BehaviorCollector.Core.Trajectory;

/// <summary>
/// 一个鼠标轨迹采样点。只保留定位所需的最小字段：时间、当时的应用、屏幕坐标；
/// 应用身份沿用事件表的口径（exe 名），身份不明时由采集器直接丢弃。
/// </summary>
public readonly record struct TrajectoryPoint(long Ts, string App, int X, int Y, int? Session);
