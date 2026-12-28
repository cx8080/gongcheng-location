# 工程location

给排水隐蔽工程影像定位管理系统（离线 PWA）。

当前版本：V1.59（Android versionCode 20，Service Worker 缓存 `pipe-photo-v36`）。

手机拍下照片后，直接读取照片自带的 EXIF 拍摄时间与 GPS 坐标，经图纸三点标定投影到施工图二维位置，形成"当时、当地"的时位记录。适用于给排水管道分段开挖、随做随填、监理难以逐段到场的隐蔽验收场景。

## 功能

- 任意 PDF / JPG 图纸上传，三点标定建立图面与实地平面映射（相似变换，≥4 点给出残差与离群判别，可选仿射校正）
- 照片 EXIF 时间与 GPS 解析，异常坐标容错，WGS-84 / GCJ-02 / BD-09 基准可选
- 照片自动落图、按图上位置聚合、按日期与相对工期回看
- 移动端实时定位、朝向与精度圈，拖动当前位置点可新增控制点校准（可撤销）
- 多图纸按定位几何判据自动选图；照片归属优先当前打开的图纸
- 数据全部存于本机（IndexedDB + localStorage），无网络可完整作业；导出/导入 JSON 合并（只增不删）
- 手机端（Android WebView APK）与网页端（PWA）两种形态，双击 `index.html` 可直接打开

## 目录

| 文件 | 说明 |
| --- | --- |
| `index.html` | 入口页面 |
| `app.js` | 主逻辑 |
| `style.css` | 样式 |
| `sw.js` | Service Worker 离线缓存 |
| `manifest.webmanifest` | PWA 清单 |
| `assets/` | 内置图纸底图 |
| `vendor/pdf.js`、`vendor/pdf.worker.js` | 本地 PDF 渲染 |
| `icons/` | 应用图标 |

## 运行

直接双击 `index.html`，或在目录下启动任意静态服务器。首次打开为空白，需上传图纸或导入既有备份。

## 许可

仅供学习与工程实践参考。
