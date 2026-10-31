# 文件

- [运行时架构与生命周期](overview.md) - 说明 VidHarbor 进程如何从配置和启动检查装配 SQLite、HTTP、yt-dlp worker 与频道调度器，并定义恢复、故障上报和有序停止的边界。
- [SQLite 模式、事务与恢复](persistence.md) - 说明 VidHarbor 如何以 SQLite 保存设置、频道、视频、通知、下载和代理，以及迁移校验、原子状态转换与重启恢复的不变量。
