# 注释规范

注释记录代码本身说不出来的东西：业务原因、设计决策、边界条件、兼容逻辑、临时规避、性能与安全约束。
判断标准只有一条——**删掉这条注释，读者会丢信息吗？** 不会就删；会就保留并写清原因。

这份规范由 `scripts/check-comments.mjs` 机械执行（`npm run check:comments`），规则原文见该脚本的
`RULES` 表；文档这里讲判定口径。

## 一、写什么

只写四类内容：

1. **约束**：外部系统、协议、平台、宿主对这段代码的要求。
2. **失败模式**：违反约束会怎样（这是「为什么」里最容易被省略的一半）。
3. **取舍**：两个方案里为什么选了这个，代价是什么。
4. **指针**：权威实现在哪个文件、哪个符号。只在确实需要跳转时写。

## 二、不写什么

- 复述代码（`// 如果为空则返回`、`// 遍历列表`）。
- 模板填充（`@param name name`、`@returns 结果`、`// 构造函数`）。
- 作者、日期、`@version`、修改记录——交给 Git。
- 注释掉的旧代码。
- 历史叙事（「原来的实现是…」「上一版这里会…」）。结论留下，故事删掉。
- 分节横幅。文件很长且确实是并列大区时，允许每区一条。

## 三、格式预算

| 位置 | 上限 |
|---|---|
| 文件头 | 全文注释不超过 5 行（含 `/**` 与 `*/`），只在文件有特殊约束时写 |
| 内部函数 | 注释块不超过 5 行（含定界符）；带 `@param`/`@returns`/`@throws` 的文档块按公共 API 计 |
| 行内注释 | 每个函数不超过 3 行 |
| 公共 API | 不受行数限制，但只写：做什么、参数含义（非显然时）、抛什么、副作用 |
| 密度 | 每 10 行代码最多 1 行注释；公共 API 文档不计入 |

超过预算时，正确的动作是重构代码或合并注释，不是换个说法通过检查。

一个 tag 占一行：`@param`/`@returns` 不许挤在同一行里。挤行省的是注释行数，赔的是
diff 可读性——评审时看不出是哪一行改了哪个参数；而 `checkJs` 读的是 tag，不是排版。

## 四、公共 API 与类型

`export` 的函数、类、常量，以及路由表里的 handler，属于公共 API，可以写文档注释。
`jsconfig.json` 开着 `checkJs`，所以 `@param {T}`、`@returns {T}`、`@typedef`、`@template`、`@type`
是**功能输入**——类型和名称必须保留，只有里面的散文可以删。

内部函数不写模板化 docstring；一句话说不清就别写。若为了 `checkJs` 的类型检查必须在内部
函数上写 `@param`/`@returns`，那个块按公共 API 的预算处理（不受行数限制、不计密度）。

## 五、TODO 类标记

`TODO`、`FIXME`、`HACK` 必须带追踪方式：`TODO(#1234):`、`FIXME(someone):`、`HACK: 见 issue 链接`。
没有 owner 或 issue 的标记会被闸门拦下——它迟早会变成没人敢删的化石。

## 六、语言

代码注释一律英文：注释、JSDoc 描述、`TODO` 说明里不出现中文，也不中英混排。
要指向界面文案时写 i18n key（`settings.dataDir`）或英文术语（data directory、unarchived、update notes），
产品名、路径、标识符照原样。中文只出现在文档里（`docs/*.md`、`README.md`、changelog、`market/`），
以及代码里的字符串字面量（界面文案属于代码，不在此规范管辖内）。

## 七、正反例

反例：

```js
// If user is empty then return
if (!user) return;
// Set name
this.name = user.name.slice(0, 20);
```

正例：

```js
// Accounts from before 2023 may have no profile.
if (!user) return;
// The third-party export API truncates names past 20 chars without telling us.
this.name = user.name.slice(0, 20);
```

压缩长注释的示例见 `src/host/notes-seen.js`——同样的事实，从十几行降到三五行的样子。
英文比中文长，5 行的文件头预算按英文行算：写不下就删细节，不要靠缩句硬塞。

## 八、评审清单

- 有没有在复述代码的注释？
- 有没有注释掉的代码？
- 公共 API 缺文档注释吗？内部函数有没有模板 docstring？
- 魔法数、兼容逻辑、workaround 说了原因吗？
- 注释和代码矛盾、或引用了已经不存在的文件/符号吗？
- 单函数注释块超过 5 行、文件头超过 5 行吗？多个 tag 挤在同一行吗？
- TODO 带 issue 或责任人了吗？
- 这些内容能不能靠改名或拆函数表达，从而省掉注释？
