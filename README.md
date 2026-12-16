# 央视直播源 · GitHub 自动刷新版

一套**不依赖任何常开设备**的央视直播地址表：GitHub Actions 每 6 小时校验并刷新一次，产物 `live.txt` 直接喂给电视盒子里的 TVBox、影视仓、派大星等直播壳。

**它不转发视频。** `live.txt` 只是一张“频道名 → 地址”的表，盒子拿到地址后自己直连央视 CDN 拉流。GitHub 只承担生成列表这件事，不消耗播放带宽，也不会成为卡顿原因。

## 直接可用的订阅地址

```
https://fastly.jsdelivr.net/gh/YanAnDesign/tv-live-list@main/live.txt
```

实测 200 / 0.5 秒，18 个央视频道。**不要用 `raw.githubusercontent.com` 和 `cdn.jsdelivr.net`** —— 国内前者不通、后者被重置连接。

备选镜像（同一份文件，主地址抽风时换着试）：

```
https://gcore.jsdelivr.net/gh/YanAnDesign/tv-live-list@main/live.txt
https://originfastly.jsdelivr.net/gh/YanAnDesign/tv-live-list@main/live.txt
https://testingcf.jsdelivr.net/gh/YanAnDesign/tv-live-list@main/live.txt
https://gh-proxy.com/https://raw.githubusercontent.com/YanAnDesign/tv-live-list/main/live.txt
```

## 在 TVBox 里配

**方式一**：设置 → 直播源 → 填上面的地址。

**方式二**：如果你的壳只认 JSON 配置，把 `tvbox.json` 里的 `lives` 数组并进去：

```json
"lives": [
  {
    "name": "央视自建源",
    "type": 0,
    "url": "https://fastly.jsdelivr.net/gh/YanAnDesign/tv-live-list@main/live.txt",
    "playerType": 1
  }
]
```

`type: 0` 表示这是频道列表文件。`playerType: 1` 是 IJK 软解，兼容性最好；播不动就改 `0` 试系统播放器。

## 覆盖频道

CCTV-1/2/3/4/5/5+/6/7/8/9/10/11/12/13/14/15/16/17，共 18 个。默认 720P。

## 文件

| 文件 | 作用 |
| --- | --- |
| `channels.json` | 频道清单，加台改这里 |
| `refresh.mjs` | 刷新器：轮询 6 个 CDN 出口，探测可用性，生成下列产物 |
| `live.txt` | TVBox 用 txt 列表（主要产物） |
| `live.m3u` | 通用 M3U，给 Kodi / VLC / 其他播放器 |
| `tvbox.json` | 可粘贴的 `lives` 配置片段 |
| `status.json` | 上次刷新结果，哪个台有问题看这里 |
| `.last-good.json` | 上次可用地址，探测失败时自动沿用，避免列表被刷空 |
| `.github/workflows/refresh.yml` | 定时任务本体 |

## 地址是怎么来的

央视网网页播放器的流地址是可推导的：

```
https://<CDN域名>/<CDN路径>/cdrmld<频道号>_1/index.m3u8?BR=<清晰度>
```

同一路流在 6 个 CDN 出口上互为备份，`refresh.mjs` 逐个探测，取第一个返回合法 M3U 的。清晰度档位从主播放列表读出：

| 值 | 分辨率 | 码率 |
| --- | --- | --- |
| `td` | 1280×720 | 1.8 Mbps |
| `ud` | 1024×576 | 1.35 Mbps |
| `hd` | 854×480 | 0.9 Mbps |
| `md` | 640×360 | 0.6 Mbps |

改清晰度：编辑 `refresh.yml`，给「生成列表」那步加一行 `env:`：

```yaml
      - name: 生成列表
        env:
          CCTV_BR: ud
        run: node refresh.mjs
```

## 为什么体育台总是 cached

CCTV-5、CCTV-5+、CCTV-16 有版权地区限制。GitHub 的 runner 在海外，探测这三个台会被拒；但**这三路地址在国内播放是正常的**（已实测 200，M3U 头正常）。

所以 `status.json` 里它们长期显示 `cached`：直接沿用 `.last-good.json` 里上一次在国内验证过的地址。这不是故障，`fail: 0` 就说明列表完整。

## 手动触发

- 网页：仓库 → Actions → refresh → Run workflow
- 本地：`node refresh.mjs`（零依赖，需 Node 18+，约 30 秒跑完）

定时为每 6 小时一次（UTC 分钟 17，避开整点高峰）。提交后会自动向 jsDelivr 发 purge 请求，避免镜像层缓存旧列表最多 12 小时。

## 加频道

只改 `channels.json`，追加 `{"id":"cctvX","name":"显示名","group":"央视"}`，推送后等下一轮或手动跑一次。地址按 `cdrmld{id}_1` 推导，理论上央视网有直播页的台都能套。

## 出问题怎么查

**列表拉不到**：先看 `https://fastly.jsdelivr.net/gh/YanAnDesign/tv-live-list@main/live.txt` 是否能打开。能打开就是盒子侧问题（壳缓存了旧配置、网络受限）。打不开就换备选镜像。

**某个台黑屏**：看 `status.json` 里它的 state。`fail` 说明探测不到地址，可能央视网改了路径；`ok` 但播不出来，多半是码率或解码问题，降到 `ud` 或把 `playerType` 改 `0`。

**镜像返回旧内容**：jsDelivr 有缓存。等 purge 生效（几分钟），或在地址里把 `@main` 换成某个具体 commit SHA 强制取新。

**全部失效**：央视网改版，模板推导整体失灵。需要重新用无头浏览器抓一遍真实地址，再回来更新 `refresh.mjs` 里的 CDN 数组。

## 边界

- 地址来自央视网公开的网页播放器，不是破解，但**不保证长期有效**——平台改版就得跟着改。
- 自己家里看，安全。**不要把这类列表公开分发给不特定人群**：向公众提供直播流属于信息网络传播行为，需要相应的版权许可，个人拿不到。
- 只覆盖央视。卫视和地方台没有这套可推导的公开模板，那是另一条路（组播转单播），且强绑定本地运营商。
