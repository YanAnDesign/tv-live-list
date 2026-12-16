# tv-live-list

个人使用的直播地址表生成器。

每 6 小时由 GitHub Actions 探测一次公开的央视网直播流地址，校验可用性后输出为播放器列表。

| 文件 | 说明 |
| --- | --- |
| `live.txt` | TVBox 等播放器的 txt 列表（主产物） |
| `live.m3u` | 通用 M3U 格式 |
| `tvbox.json` | 可直接粘贴的 `lives` 配置片段 |
| `channels.json` | 频道清单 |
| `refresh.mjs` | 生成脚本 |
| `status.json` | 上次校验结果 |

## 手动运行

```bash
node refresh.mjs
CCTV_BR=ud node refresh.mjs   # 换清晰度 td/ud/hd/md
```

地址形如 `cdrmld<频道号>_1`，同一路流在多个 CDN 上互为备份，脚本逐个探测取第一个可用的。失败时沿用上一次可用地址，不会把列表刷空。

仅供个人在家庭网络内使用。
