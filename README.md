# 合成研究索引的引文账本

档案室可以用这套离线命令行工具接收研究作品和引文的交接册，检查收册状态，按学科和机构对账，签发可从原件复核的汇总。示例中的作品、机构和规则均为合成。

## 开始使用

需要 Node.js 22。npm ci 安装锁定的 TypeScript 依赖，npm run build 编译，npm test 运行测试，npm run acceptance 使用独立临时文件完成两期签发与回查。编译后用 npm run ledger -- 操作名运行。tests/sample.ts 提供可生成的输入。

原件清单是 JSON 对象，sources 数组中每项包含唯一 label 和相对清单目录的 file。策略文件包含 ledger、institutions 和 subjects。机构配置 id、name 和可提交的 fields，学科配置 id、name 及签发最低作品数 minimum。时间以交接纪要的整数分钟为单位，与作品发表年相互独立。--cutoff 含这一分钟，--first 和 --last 含两端。--width 指读取原始字节的块长，默认 65536 字节。

## 收册及计算口径

每条记录由 RS 字节 0x1E、单行 UTF-8 JSON 正文、LF 字节组成。单条正文最多 32768 字节。一个文件可依次装若干交接册，相邻册可独立核验。开册字段为 kind=open、schema=1、issuer、issue 和 minute。正文填完后，合册记录含 kind=close、entries 和 digest。digest 是每条正文记录整帧的 32 字节 SHA-256 按原顺序拼接后再取 SHA-256 的十六进制表示。原件引用包括文件标签、册号、提交方、起始偏移、排除末端的结束偏移和整帧 SHA-256。

作品记录为 kind=work，带 id、version、title、field、year 及 affiliations。引用记录为 kind=cite，带 id、version、from、to 及 evidence。撤回记录为 kind=retire，带 target（work 或 cite）、id、version 和 note。交接记录为 kind=handover，带 id、from、to、scope、works、effective、version 及可选 withdrawn：works 逐项列出移交作品的编号与约定版本，移交对象沿用原版本，修订号连续不断；scope 为 works 时仅移交作品，为 works_citations 时连同这些作品发出的引文一起移交。修订号从 1 连续递增，第一份受理的提交方保有更正权。同一分钟的同号同版本若出现不同内容则隔离。同机构同交接册编号收到不同内容也视为竞争。完全相同的交接册按原件标签及所在位置选择一份，仍可在收册视图检查镜像。损坏的册不发生业务变化。

一所机构停止维护一批作品时，移交双方各自在封闭册中提交内容完全一致的交接记录，两份对得上才生效；生效分钟起，移交范围内记录的更正权由 to 方继承。生效前旧机构照常更正，其已交出的更正仍然有效并据以续接版本。新机构在双方册到齐确认前送到的稿本不予追认，记为 premature；生效后旧机构对已转出对象的提交记为 transferred。只有一方提交、范围不一致或已撤销的交接分别记为 pending、mismatched、revoked，均可在 preview 与 handover 操作中查询。撤销以更高版本号的 withdrawn 记录在生效分钟前送达为限，生效后送达的撤销无效。仅交作品时，这些作品发出的引文仍归原机构负责，照常受理，不要误拒；已转出的作品不再放行。未移交的作品和引文照旧办理。签发与复核一律按各档案截止分钟的权限与证据复算，经过暂缓区间的项目也不例外。

统计仅计入在报告发表年范围内的作品及其发出引用。较早的被引作品仍可作为端点。撤回的作品不构成可连结端点。引文须由发出作品的提交方发出，同一对起止作品只计一条有向关系，保留其他已认可证据。每篇被统计作品对其去重后的机构发出共 10000 个份额单位。每条有效引文在起点和终点分别清算 10000 单位。单位不能整除时，余数按机构编号的稳定顺序分发。每个学科的份额、引用矩阵和汇总应各自平衡。

## 操作

| 操作 | 主要用途 |
| --- | --- |
| preview | 传 --manifest、--policy、--first、--last 和 --cutoff，显示收册状态、指标和未采用的引文。 |
| explain | 同 preview，另用 --ref 给作品编号，回看当前附属机构、交接和引文。 |
| route | 同 explain，可用 --depth 限定从作品查的最长引用链。 |
| field | 同 preview，另用 --field 取得一项学科及关联矩阵。 |
| partners | 同 preview，另用 --institution 取合作量与例证。可用 --field 限定学科，--examples 限定每伙伴附带的最多实例。 |
| edges | 同 explain，列直接关联边和被排除的边及引用。 |
| revisions | 同 preview，可给 --issuer 限定一方，查看各修订的受理、拒绝和来源。 |
| handover | 同 preview，另用 --institution 生成该机构的交接核对单。接任方的核对单只含编号、版本与分钟，即使权限判断和统计均正确，也不含旧机构未移交的作品内容或完整引文证据；原机构的核对单含已确认移交的编号、生效分钟及其仍负责记录的完整内容，可自行对账。 |
| balance | 同 preview，检查机构份额和跨学科矩阵与汇总能否分别核对。 |
| issue | 同 preview，另给 --name 和 --out，把汇总和实际使用的出处签发到新路径。 |
| verify | 传 --manifest 和 --archive，按档案原规则及时点重建。 |
| original | 同 verify，另用 --ref 给作品或引用编号，取可由原始范围及摘要复核的记录。 |
| compare | 传 --prior 和 --archive，比对同一账本同一发表期先后签发的工作量、学科总项和来源差异。 |

正常退出 0。当前覆盖不足的预览退出 2，复核结果有差或找不到原始引用时退出 3。输入错误或失败的签发退出 1。签发不覆盖已有文件。按原时点复算需要保留签发时使用的交接册和标签。
