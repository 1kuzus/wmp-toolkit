# wmpdec (WeChat Mini Program Decompiler)

`wmpdec` 是一个小程序反编译工具，用于从 `.wxapkg` 包中还原出小程序项目代码。

## 安装

需要 Node.js 18 及以上版本：

```bash
npm install
```

## 快速使用

```bash
node cli.js example.wxapkg -o ./output
```

## CLI

```text
node cli.js <input.wxapkg> [-o output] [--no-views] [--no-format | --format-all]
node cli.js [--version | -h | --help]
```

| 选项             | 是否必填 | 说明                                                        |
| ---------------- | -------- | ----------------------------------------------------------- |
| `input.wxapkg`   | 是       | 待还原的明文 `.wxapkg` 文件路径                             |
| `-o`, `--output` | 否       | 输出目录路径，默认为 `<input>.decoded`；若已存在须为空目录  |
| `--no-format`    | 否       | 跳过格式化                                                  |
| `--format-all`   | 否       | 同时格式化常见第三方库与插件脚本（默认仅格式化业务脚本）    |
| `--no-views`     | 否       | 跳过 WXML、WXS、WXSS 视图层还原，仅处理脚本、配置与静态资源 |
| `--version`      | 否       | 打印当前版本号（来自 `package.json`）                       |
| `-h`, `--help`   | 否       | 显示帮助信息                                                |

示例：

```bash
node cli.js example.wxapkg
node cli.js example.wxapkg -o ./output
node cli.js example.wxapkg -o ./output --no-format
node cli.js example.wxapkg -o ./output --format-all
node cli.js example.wxapkg -o ./output --no-views
```

## 参考与改进

- [biggerstar/wedecode](https://github.com/biggerstar/wedecode)（传统视图还原部分改编自其 WXML 解析与渲染实现）
- [qwerty472123/wxappUnpacker](https://github.com/qwerty472123/wxappUnpacker)

本工具在社区项目的基础上，重点做了以下改进：

1. **反编译效率与内存开销优化**：基于 Acorn 词法流式扫描与语法树分析提取业务 JS，避免在反编译大型小程序包（如 50 MB 以上）时静态方案将全量 `app-service.js` 加载到内存导致内存开销过大，同时避免动态方案因为缺失微信运行时环境与基础库接口、或顶层脚本触发运行时异常导致异常退出。
2. **支持 Glass-easel / Skyline 模板反编译为 WXML**：支持新式 Glass-easel / Skyline 的 `batchAddCompiledTemplate` 模板静态反编译。

   ![](../images/wmpdec-glass-easel.png)
3. **优化了经典 WCC WXML 模板反编译、WXS 脚本提取、动态注入配置还原能力**。

## 测评

> 以下测评为自建样本集上的非权威实测结果，受样本选取、工具版本及本机环境影响，仅供参考。完整数据集样本列表见 [evaluation.md](evaluation.md)。

### 速度与稳定性

![](../images/wmpdec-speed.svg)

- **测试数据集**：100 个常见知名小程序 `.wxapkg` 包（体积分布为 50 MB 以上 20 个、20–50 MB 10 个、20 MB 以下 70 个）
- **运行配置**：逐个工具串行执行（单工具独占 CPU），统一并发度为 4；50 MB 以下包 2 分钟超时，50 MB 以上包 5 分钟超时。
- 超出时限未结束记为**超时**；进程崩溃、未执行或未产出有效业务还原文件记为**异常退出**；完整跑完并产出有效反编译文件记为**成功还原**。单包平均耗时仅对各工具「成功还原」的样本取均值（不计入异常退出与超时包）。

### 反编译质量

![](../images/wmpdec-quality.svg)

- **测试数据集**：反编译质量测评选取 12 个被测工具均能完整反编译并正常退出的小程序包，由 Gemini Neon (Extra High) Agent 直接分析原始 `.wxapkg` 包内容（`app-config.json`、`app-service.js`、`page-frame.html` 等），随机选取检查点并为每项记录特征（函数/接口标识、模板表达式、样式规则、配置键值等），由 GPT-6.3 Astra (Max) Agent 与人工交叉核验检查点有效性。最终选取 8 个维度共 150 项检查点。
- **核验方式**：由 Gemini Neon (Extra High) Agent 与 GPT-6.3 Astra (Max) Agent 独立进行核验（核验以内容为准，不会因输出目录结构差异判错），当结果出现不一致时由人工进行最终判定。常见不通过检查点的情况为：目标文件缺失、目标文件内容错误（如只输出占位模板）、关键内容（业务逻辑、WXML 标签/属性、核心配置字段等）缺失。
