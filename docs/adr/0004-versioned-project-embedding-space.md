# 版本化项目嵌入空间

每个项目同一时刻只激活一个有版本的嵌入空间，空间身份包含模型指纹、向量维度、比较语义和索引代际；同一向量集合不得混入不同空间的数据。写入前必须验证批次数量、统一维度和全部有限数值，首次向量按实际维度创建 schema。模型或维度变化时不得追加、删除旧表或静默转换，而是保留旧代际、维持全文检索并标记需要重建；新代际完成验证后才能原子切换为 active，避免跨模型语义污染和用户数据损坏。

检索一律把字词名次和向量名次融合（#1312，2026-12-15 修订）。规范块表是字词检索的唯一来源，查询切得出字词时总会参与；向量只对 active 且身份匹配的空间使用，是加速层，不再是「有结果就不查字词」的完整答案。只靠字词命中的段落（专有名词、人名、作者自造的词）因此不会被向量前几名挤掉，没有向量的块也照样能被查到。

- 融合用名次倒数和（RRF），k = 60，写在 `src/shared/knowledge-recall.ts`，写作快照（`recallLanes`）和知识库页查找（`searchInternal`）共用。用名次而不用分数，是因为向量距离分与字词的 BM25 分不在同一尺度上。
- 同分时字词命中的排前。两边各取 topK 段再融合，所以字词第一名一定留在结果里：能排到它前面的只有两边都命中的段，而这些段最多 topK − 1 个。
- 每段的分数沿用它的来源：向量命中保留原来的距离分（写作快照对 l2、cosine 是 1/(1+距离)，对 dot 是 1/(1+e^距离)；知识库页查找一律 1/(1+距离)，两处对 dot 的差异是原有的，本次不动），只有字词命中的仍是 0.5。提示词里「相关度」的写法因此不变；排序以融合名次为准，下游不按分数重排。
- 查询切不出任何字词、而向量已有结果时，字词一侧不参与，免得「全部匹配」的空条件把全库按文本序混进来。
- 两个读点的失败语义不变：写作检索遇到空间不匹配时不走向量，只用字词；知识库页查找向量出错时只用字词结果，字词出错时只用向量结果。

写入不再让整库退回字词检索（#1312，2026-12-16 修订）。一个向量代要覆盖全部规范块并通过查询探测，才能**成为** active；成为之后，规范文本的增、改、删都不改 active 指针。没有向量的块只走字词，不算缺陷。此前「纯文本写入先撤销 active」的规则依赖「active 必须一直全覆盖」，融合读取之后这个前提已经不成立。

- 导入创作资料、定稿入库、拆书参考共用一份只读计划（`planIncrementalEmbedding`）：有 active 且模型身份一致，或知识库还是空的且没登记过任何向量代，才为这一份请求嵌入；否则只存文本，不联系服务商。身份里含服务地址，所以正文只发往建索引时用的那个地址。
- 请求在知识来源门闩外发。写入时在同一次持锁里重新算一遍计划，身份或维度对不上就丢掉这批向量，只存文本。
- 嵌入失败（连不上、报错、返回的不是合法向量）不让导入失败，这一份先按字词查，缺的向量由设置页补全。无效响应此前会让导入失败；界面导入原先不请求模型，从不碰上这个报错；现在也请求了，若沿用旧规则，服务商返回一次坏结果就会让资料存不进去。原先重新抛出（859727db7，2026-07-31）是为了不让坏向量写进 LanceDB；现在坏向量同样不写入。拆书参考的重试去重靠收据里的内容哈希和完整性核对，不依赖这个报错；只存了文本的参考再导入时认作同一份，不重新请求，向量由补全补上。这些段计入知识库页和设置页的缺失段数。
- 补全和重建是同一条路：缺几段补几段，见下面「重建分批存，能停能接着做」。没有任何路径在作者没触发时对整库嵌入。
- 三个导入入口写入新资料前都在拿到写锁之后再查一次这次导入还算不算数（`withImportGate`），等待途中作品已经切走就不写入。
- 只有导入创作资料能中途取消：取消会中止在途请求，等写锁、或拿到写锁后还在读已有资料时取消也不写入；已经开始写就写完，不在清理旧资料的半途停下，免得只换掉一部分。取消按导入编号认，同一部作品的另一次导入不受影响。定稿入库没有取消入口，要等服务商返回。
- 拆书参考沿用自己的补偿：请求之前先清掉同一份不完整的旧副本；写入后发现这次拆书已经停下，就把刚写的删掉。

字词检索用扫描，不建全文索引（#1312，2026-12-16 增加，维护者同意）。此前把命中的段落整行取回主进程再打分，常用词在一千万字的书里要取回两万多段，单次停顿约 0.36 秒。`electron/services/knowledge-word-search.ts` 改为只带回每段的行号、文档、段长和每个检索词的词次，算出每段最高可能的得分，再从高到低分批读正文精确打分。

- 名次、顺序和分数与逐行查全等，不是近似。第 N 名的得分严格高于剩下各段的最高可能得分才停；相等时继续读，同分的段落才不会漏。文档频率、平均段长按准确值算。
- 检索词不超过 4 个时让数据库数出准确词次；更多时只标记有没有，词次上限取「段长除以词长」，逐个数比多读几段正文慢。
- 先按命中取正文，最多 2501 段：不到 2501 就直接打分，超过才扫描。少见的词因此和逐行查一样只查一次。两步不能同时发出，会互相抢线程，一千万字里查不到的词因此慢了 5 毫秒。没有检索词（只有标点）时全部取回，和原来一样。
- 检索词分成最多 4 组并行扫描，各组按行号对齐，不依赖数据库的返回顺序：先逐个比对行号，一致就直接用，不一致才重排；某组缺行或多行就报错，不猜。一律按行号查表也对，但一千万字写章的单次停顿会从 19 毫秒变成 35，所以先比对。前提仍是同一个表句柄、同一个版本：写章固定了版本，知识库页每次新开句柄并持有知识来源门闩。
- 行号只在同一个版本里有效。查找途中若放进写入和整理，旧版本的文件会被清掉，读正文失败、查不到东西。所以知识库页的整次查找都在门闩里，不能只在打开表时拿。
- 有没有某个词由 `LIKE` 判断，`_` 和 `%` 会被当成通配符。`knowledgeTerms` 只切出字母、数字、汉字和连字符，不会带上它们；以后放宽切词规则，要先换成按字面匹配的写法。
- 评估过 LanceDB 的全文索引，没有用：
  - 原型里只算字词这一步、写章 48 个检索词、一千万字：逐行 425 毫秒，扫描 166，索引 94（扫描还没有分组并行）。整条写章查资料有了扫描已在上限以内，索引省下的这点时间作者感觉不到。
  - 索引要随写入维护，整理一次由约 0.1 秒变成 3.5 秒（一千万字），作者要多等，清理也会改版本号。
  - 索引按二元组切词，单字、长词和英文数字查不了，这几类仍要扫描，等于两套取回方式并存。
- 扫描的耗时随字数线性增长。2026-12-16 本机实测，改前改后交替，二百万、一千万字各 15 次，二千万字 5 次，取中位，单位毫秒：

  | 字数 | 写章查资料（打开作品后第一次） | 写章查资料（再查） | 知识库页查一整句 | 最长一类停顿的中位 |
  |---|---|---|---|---|
  | 二百万 | 173 变 129 | 141 变 106 | 92 变 65 | 67 变 14 |
  | 一千万 | 580 变 256 | 526 变 233 | 428 变 180 | 359 变 33 |
  | 二千万 | 1040 变 369 | 940 变 351 | 823 变 302 | 694 变 60 |

  一千万到二千万字，每多一百万字约多 11 毫秒。
- 另测了单字、单个词、长词、混英文数字、几乎每段都有的词、查不到的词和只有标点，多数更快或持平，停顿中位都不超过 20 毫秒。略慢的是一千万字里知识库页查单字，79 变 83 毫秒，两侧区间重叠：命中刚过 2500 段，先取的那一批白取了。为几毫秒再加一条路不值得。
- 片段攒到 49 份、快要整理时（一千万字，各 8 次）：写章第一次 652 变 325，停顿 388 变 24；知识库页查混英文数字 126 变 133，其余更快或持平。
- 没整理过的老库会暂时变慢，只到升级后第一次写入知识库为止（例如定稿一章），那次写入会触发整理。改后一次查找要多读几趟，片段成百上千份时，每一趟都要逐份打开。2026-12-16 本机实测，改前改后交替，取中位，单位毫秒：

  | 查找 | 二百万字、593 份片段（各 10 次） | 一千万字、3160 份片段（各 6 次） | 一千万字，写入一次整理后（各 6 次） |
  |---|---|---|---|
  | 写章查资料（第一次） | 675 变 854 | 3299 变 3327 | 570 变 276 |
  | 写章查资料（再查） | 670 变 788 | 3558 变 3547 | 535 变 268 |
  | 知识库页查短语 | 320 变 491 | 1524 变 2369 | 176 变 147 |
  | 知识库页查一整句 | 412 变 519 | 2107 变 2388 | 478 变 200 |

  一千万字时知识库页查短语多约 0.8 秒，最慢的一轮多 1.2 秒；停顿都变短，写章第一次 415 变 41。没有给老库另留一条取法：那样每次查找都要多问一次片段数，而它只服务升级后的这一小段时间。
- 什么时候再考虑索引：一部书超过三千万字（按上面的增长推算，写一章查两次合计接近 1 秒，查一整句的单次停顿接近 0.1 秒），或本机空闲时写一章查资料合计超过 1 秒、知识库页查找单次停顿超过 0.1 秒。先试把分组加多，再评估索引。

写入越多碎片越多，满 50 份就整理（#1312，2026-12-16 增加）。LanceDB 每次写入都新增一份数据片段和一个旧版本，不会自己合并；查询要逐份打开，所以书越长查得越慢。`electron/services/knowledge-tidy.ts` 在写入成功后看 `chunks`、`documents` 和各张向量表的片段数，任一张满 50 份就把这几张一起整理。

- 步骤固定为：`chunks` 和 `documents` 同时合并、每张向量表合并、`chunks` 和 `documents` 清旧版本、每张向量表清旧版本。合并和清理分开调用 `optimize`：合并时 `cleanupOlderThan` 传 1970 年，清理时传现在。
- 导入和定稿触发时，那次持锁里至少做第一步；保存资料、重新导入还没更新成的同一份资料触发时，先返回，第一步紧接着排队（见「保存资料时一并更新检索」）。没到 1 秒就接着做，到了 1 秒把剩下的交给后台，每步单独排队拿锁。日常每 50 次写入整理一次，通常一次做完；老用户升级后的第一次自动分步，不为老库写特例。
- 合并 `chunks`、`documents` 会改版本号，升级前开出、还没写完的运行带着 version 1 的取材快照，恢复时 `verifyWholeLibrary` 认版本号，所以这一步只跟着触发它的写入做：那次写入本来就改了版本，在途写作不多失效一次。保存资料时换段先提交、合并随后才排队，也一样：新开的运行都带 version 2 快照，两步之间不会再有人取到 version 1。向量表的版本快照不看。version 2 的快照逐段核对，不认版本号，整理不影响它（ADR-0063）。
- 清理也会顺手合并：表里又攒下两份以上片段时，`optimize` 照样合并并改版本号。两步之间别的导入可以插进来，所以清理 `chunks`、`documents` 之前核对版本，和合并完的那一版不同就跳过，留到下次。补全向量之后只整理向量表，同样是为了不动这两个版本号。
- 整理不放进 `changeTablesOrRestore` 的回调：那里失败要退回写入前的版本，整理失败只该记日志，资料已经存好。清掉旧版本之后也就退不回去了。
- 中途停下、换作品、退出或被强杀都不用补救：每一步提交后库都是完整的，没做的步骤等下次满 50 份再做。合并完、还没清旧版本时停下，旧文件会留到那时，多占一份磁盘。换作品、关作品时做完手上这一步就停；删除作品用 `stopKnowledgeTidy`：先让整理停下，再排队拿一次锁，还没写完的资料、持锁里的第一步和保存后排着队的整理也一起等完，否则 `closeConnection` 会因为锁被占报 `GENERATION_KNOWLEDGE_BUSY`。它自己要拿锁，不能在持锁时调用。
- 换作品不等上一部停下，两部的整理可以同时在跑，所以进度和结束都带作品路径，界面按作品分开记。
- 整理不检查段落有没有向量，也不动 `active`。
- 后台要先脱离写入的持锁上下文（`outsideKnowledgeSourceGate`）再排队，否则被当成重入，锁放掉以后还在改表。
- 以后给表建了索引，单独清理也会改版本号。到时文字表的合并和清理要放在触发写入的同一次持锁里、用一次 `optimize` 做完。现在不建，见「字词检索用扫描，不建全文索引」。
- 核对哪些段有向量时只读 `id`：维度看表结构，空值用 `vector IS NOT NULL` 排除；判断一代是否完整时另比总行数，多出来的空向量行不会漏过去。
- 向量里的非有限数不在读取时查，只在写入前拦：服务商返回、导入、补全、重建都按存成单精度以后的值检查，1e39 这种存进去会变成无穷大的也拦下。分代向量表和这项检查是同一个提交加的（349def747），更早的向量只在 `chunks` 表里，登记成 `legacy:unknown`，和任何真实模型都对不上，不会被当作可用。
- 打不开的向量表跳过，不挡其余的表：建表失败会留下空的 `.lance` 目录，LanceDB 照样把它列成一张表。

保存资料时一并更新检索（#1312，2026-12-16 增加）。原来保存只改项目副本，作者要再点一次「更新检索」，忘了点，写作、审稿、修稿就查不到那份资料。现在保存就是更新，没有第二个入口。

- `saveDocumentCopy` 持锁做两件事，再返回界面：先把作者的文字写进副本并标成未更新，再换掉 `chunks` 里的段，最后才把副本标成已更新。中途失败或被强杀，文字都在，副本仍是未更新，列表标出这一份；换段失败放在 `searchError` 里，`success` 只说文字存没存住。返回的状态由换段结果得出，不再读一遍副本：已经存住了，读失败不该变成保存失败。
- 重试就是把同样的内容再存一次，不另设通道；内容没变、检索也没过期时什么都不写。空内容可以存，没有可查的段，标记留着。
- 换段时所有段都用新编号。段数变了，旧段上记的总段数就不对，`canonicalHits` 逐行核对会让整次查资料失败，所以不保留旧编号。文字没变的段把旧向量搬到新编号，不重新请求。
- 缺的向量在锁外补：界面保存完接着调 `kb:fill-document-vectors`，不等它返回。同一部作品的补全排队，重建在跑时等它结束再看还缺什么。只补这份资料此刻仍缺的段，一批一存；每次请求前核对检索模型没换过、这份资料没又变成未更新，换了模型不再发给原来的服务商，同一个模型换了密钥就用新的，作者删掉的文字也不再发出去。断网、限额、密钥错时停下，缺的并进「有 N 段资料还不能按意思查找」，由设置里的补全接着做。
- 缺的编号只算一次，每批按编号取文字，同时重核副本和登记；每批的段数按当时的模型设置，一批就是一次请求，两次请求之间一定核对过。保存会给所有段换新编号，所以旧编号取不到文字就是资料又改了，这趟停下，由那次保存自己的补全接手。原来每批重算一遍缺哪些：没整理过的一千万字库上，30 万字资料每批占锁 0.15 到 0.23 秒，每批 4 段时合计 31 秒；现在每批 0.02 秒以内，开头算一次 0.15 秒。
- 分段长度按当前检索模型的设置，与导入时一致。改一处时要重新请求的段数不固定：后面的段落从哪里切断会跟着变，直到分界重新对上。合成资料 30 万字、773 段，随机改一处 60 次，一半只动 1 段，九成不超过 16 段，最多 83 段。
- 某张向量表打不开时，字词照样更新。它若是正在用的那一代，改成 `inactive`，查资料只按字词，缺的段数如实显示；停用写在换段之前，中途被强杀时旧向量不会还挂在正在用的那一代上；后面的写入失败、各表退回原样时，登记也一起退回。向量表都读得了就不读登记，登记坏了不挡字词更新。补全时先试着接着用这张表，读不了再另建一张。
- 列表上的「还查不到」由 `kb:list-stale-documents` 另外读，列表先出来。它要读每份资料的副本，一千万字库 3160 份，同一进程第一次约 0.4 秒，磁盘缓存冷时量到过 6 秒；每 200 份放一次锁，写章不用排在整趟后面。
- 列表按导入先后排：换段会改文档行，按表里的次序排，刚保存的那份会跳到最后。
- 重新导入内容相同、还没更新成的资料，也走同一套补全。重建在跑或前面还有补全时，导入不等它返回，缺的由排在后面的这次补上：重建可能要几十分钟，导入对话框停着说不出原因。
- 保存触发的整理放到后台，保存不等它；排队时就登记，换作品能把还没开始的取消掉，不会给关掉的作品继续合并。向量补齐以后另外整理向量表。实测一千万字：整理过的库，保存 1 万字到 30 万字 0.14 到 0.32 秒返回；升级后没整理过的老库，第一次保存 2.1 到 2.8 秒返回，随后第一步合并要占锁，读别的资料、查找、写章查资料在这期间等 7.7 到 9.7 秒，约 1.5 秒后出现整理进度。只有第一次这样。

重建分批存，能停能接着做（#1312，2026-12-16 增加）。原来换检索模型后要把整部书一次算完才落盘，途中导入一份资料、撞一次限额或关掉软件，已经算好的全部作废。千万字的书要算十几到几十分钟，作者等不起第二遍。现在算好一批存一批，缺什么每次从库里现算。

- 落盘的只有现成的两样：清单里一条 `building` 的代，和它那张表里的行。清单格式不变，旧版能打开，也会照旧忽略 `building`。缺哪些段 = 规范块表的编号减去向量表的编号，不另存进度。途中导入的自动算进来；改资料会换新编号，删资料会删所有向量表里的行，所以改掉、删掉的自动算出去。
- 目标代按 active、building、inactive 的次序挑身份和维度都相同的一份，都没有才新建。接着用之前先对账：`building`、`inactive` 删掉不在规范块表里的行；有重复行、空向量或打不开就不用它，另建一份。active 有多余的行时不原地改，隔离新建，旧的照常查询。
- `inactive` 的代接着补时记回 `building`。它以后若没建完、又有别的代建成启用，会一起清掉。
- 先登记 `building` 再建空表。登记了却没有提交过的版本，说明建表途中被结束，下次读清单时删掉目录和登记。清单是作品里的文件，可能来自别人，里面的表名不能直接拿来删表。表名正好是这一代该有的名字、又没有别的登记在用，才算这一代自己的表；不是自己的 `building` 登记在读清单时就去掉，不动表，所以后面删目录、删表、对账删行碰到的 `building` 都是自己的。原来先建表后登记，被结束时留下的目录没有主人，编号也被占住。
- 一段不缺才切换，核对和切换在同一次持锁里做；中间又进了新资料就接着补。没建完的代不参与查询。
- 真的换了一代启用，才把其余 `building` 的表和登记清掉，不管是哪个模型：它们没建完，又已经用不上。只是检查或补全正在用的那一代时，只清同一个模型多出来的，别的模型的留着：作者换到新模型停了一半，换回原来的检查一次，再换过去还能接着做。建成过的 `inactive` 代照旧留着。
- 请求服务商在知识来源门闩外，4 路同时发。写入在门闩里，攒够 500 段或 5 秒写一次；停止、等限额、出错之前先把手上的写掉。被强杀最多丢 5 秒内算好的；点停止后立刻关软件也一样，最后这一批可能来不及写。换作品、新建作品先等重建停完再换库，算好的都存下。实测多等：整理过的库，二百万字库刚启动后第一次量到 0.42 秒，其余都在 0.25 秒内；一千万字没整理过的老库多数 0.2 到 0.7 秒、最久 1.1 秒，其间主线程停顿不超过 0.05 秒；等待超过 0.5 秒时界面照旧提示「正在打开作品」。建完只整理刚建好的那张向量表（片段满 50 份时才真的做），已停用的旧表不碰。
- 重建不合并 `chunks`、`documents`，没整理过的老库也一样：重建开始时没有写入，合并会改版本号，带 version 1 取材快照的运行就恢复不了。
- 缺的段一次扫出正文放在内存里，每取一批先比文字表的版本号，变了就重扫剩下的，所以途中删掉的资料不会再发给服务商。不按编号分批取：没整理过的一千万字库上，按编号取 2000 段要 3 秒，整表扫一遍 0.6 秒。
- 2026-12-16 本机实测。重建途中每隔 0.4 秒做一次写章查资料，假服务每批 50 段、1.5 秒回一次。已整理过的库每 12 次查资料导入一份资料；没整理过的老库不导入，因为导入会触发整理。表里是毫秒：

  | 库 | 查资料中位 | 95% 以内 | 最慢 | 主线程停顿最长 | 内存峰值 |
  |---|---|---|---|---|---|
  | 二百万字，重建 | 103 | 167 | 286 | 45 | 283 MB |
  | 一千万字，重建（两次） | 190、191 | 289、276 | 446、375 | 99、88 | 420、467 MB |
  | 一千万字，不重建（两次） | 241、272 | 400、506 | 421、575 | 32、119 | 352、278 MB |
  | 二百万字老库，重建 | 463 | 535 | 717 | 56 | 400 MB |
  | 二百万字老库，不重建 | 617 | 1008 | 1086 | 78 | 321 MB |
  | 一千万字老库，重建 | 2846 | 3693 | 4035 | 553 | 1079 MB |
  | 一千万字老库，不重建 | 2886 | 3539 | 3539 | 395 | 652 MB |

  重建没有让查资料明显变慢。老库指升级后还没写入过资料、没整理过的库，一千万字的查资料本来就要近 3 秒，第一次写入整理之后降到 0.3 秒左右。
  重建途中导入一份资料，最慢 483 毫秒（二百万字）和 837 毫秒（一千万字），95% 以内分别是 483 和 205 毫秒：导入要等手上那一批向量写完。
- 一轮下来一段都没存进去、缺的段也没变，就报 `EMBEDDING_SPACE_VERIFY_FAILED` 停下，不无限请求。
- 服务商出错分三种处理：限额（429，且不是余额用尽）自动等，重试发出后到有答复之前仍显示在等，免得界面来回闪，按 1、2、4 到 15 秒，有 Retry-After 就等够它说的时间；连续 10 分钟一段没进，或者要等的时间超过这 10 分钟剩下的，就停下说明；5xx 和断线，这次已经存进过一批就重试 3 次，一批都没成过就立刻停下，多半是地址或网络没配好；Key 不可用、余额不足、没有这个模型立刻停下说明。停下的都保留已经存好的。
- 只由作者点按钮开始。停止、关软件、断网、被结束之后都不自动继续，设置页留「继续重建」按钮：接着做会花钱，重开软件不等于同意。
- 正文和 Key 只发往作者当前设置的地址。每次发请求前（一批拆成几次发时，每一次之前）和切换前都重新读一遍设置，协议、地址或模型名变了就停下，不切换；同一个模型换了 Key，后面的请求用新 Key。
- 一部作品同时只有一次重建。同一个模型再点一次，并进正在跑的那次；换了模型再点，先停旧的。切换作品、新建作品、清空知识库、删除作品都先停，等它停完再动手。
- 进度靠主进程推送，读检索状态时再核对一次：状态说没有在重建，界面就去掉这部作品的进度。等限额或等答复时点停止、手上又没有要写的，结束不经过知识来源门闩，结束消息和迟到的状态谁先到没有保证。
- 剩余时间按这一次的平均速度算，满 15 秒、存下过几段、又不在等限额时才给，算不准就不显示。
- 顶栏胶囊只有一个位置，次序是：有运行等作者确认、整理、写作运行、重建。重建最长，排在最后才不会挡住写作进度。运行侧页里整理和重建各列一张卡，各有各的停止；设置页的检索索引栏也有停止。
- 换了检索模型、还没建完时，查询用新模型算，和旧索引对不上，所以这段时间只按字词查，知识库页和设置页都写明。没有改成继续用旧模型查：那要把检索词发给作者已经换掉的服务商。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/pages/knowledge-rebuild-presentation.ts`

- `getVectorRebuildPresentation`：规则：确认主进程有可用嵌入模型之前故意不出现重建动作，状态检查本身从不联系该服务商（原文：The rebuild action is intentionally absent until the main process confirms that a usable embedding model is configured. The status check itself never contacts that provider.）

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/__tests__/embedding-batch-contract.test.ts`

- 首批少一个向量必须立即失败，后一批多出的结果不能补数。（原文：The later 51-item response cannot mask the first batch's missing item.）

### `electron/__tests__/knowledge-base-volume.test.ts`

- `volumeWithoutHardLinks`：exFAT、FAT32 卷上建不了硬链接（Windows 报 ERROR_INVALID_FUNCTION，#571）；LanceDB 本地提交靠硬链接，每次都会失败。
- macOS 的 msdosfs 没有 link 操作，返回 ENOTSUP（XNU vfs_init.c 的 vn_default_error）。
- 只有能证明卷不支持硬链接的码才引导作者搬书；权限、磁盘满、句柄用尽等照常报原因。 Windows 上 EPERM 来自 ERROR_ACCESS_DENIED（libuv win/error.c），是权限问题。

### `electron/__tests__/lancedb-contract.test.ts`

- `LANCE_2_0_FOOTER`：Lance 数据文件末 8 字节是 major(u16 LE)、minor(u16 LE)、'LANC'。 2.0 格式按历史编号写成 0.3（legacy 是 0.2，2.1 起写作 2.1），0.22.3 实测如此。

### `electron/__tests__/vector-store-dimension.test.ts`

- LanceDB 会列出无效的 .lance 目录，测试要求保全外来目录并避免分配新一代。（原文：LanceDB enumerates any `*.lance` directory as a table name even when it is not a valid table. The important invariant is that the foreign directory remains untouched and no new generation is allocated.）

### `electron/controllers/__tests__/kb-controller-project-context.test.ts`

- 导入路径同样不能带上生成模型：没有可用检索模型时应当以「未配置」的模型导入（纯 FTS）。

### `electron/controllers/kb-controller.ts`

- 配好可用嵌入模型后才展示操作或发起服务商请求。（原文：Do not cause a provider request, or even offer the action, until the user has configured a usable embedding model.）

### `electron/embedding.ts`

- Vela 嵌入服务 — 主进程使用 提供文本向量化能力（调用远程 Embedding API） 支持 OpenAI 和 Gemini 两种 Embedding API 注意：向量存储和检索能力已迁移至 vector-store.ts (LanceDB) 本模块仅保留 Embedding API 调用和文本分块功能
- `start`：单句可能远超分块上限；强制切分，防止本地模型仍收到超长输入。

### `electron/knowledge-base.ts`

- `ensureMigration`：每次知识库操作都要重查待迁移状态，不能沿用上次许可，也不能隐式启动迁移。（原文：Recheck every operation; an earlier successful read cannot authorize a newly appeared pending migration. This check never launches a migration.）
- 只持久化可公开比较的模型身份，绝不写入 API key。
- 向量代必须覆盖全部规范分块才能激活；激活之后不要求持续全覆盖。已有文本却没有 active 的知识库，增量导入只存文本，直到作者显式全量重建。
- `captureKnowledge`：One initial retrieval; later generation guards re-read identities without another embedding request. 重排请求在门闩外发，最长 10 秒的网络等待不挡知识库写入；门内先只读候选，重排后只对选中的段落做完整性核对。
- `saveDocumentCopy`：存文字并更新字词检索，不联系检索模型。
- `fillDocumentVectors`：补这份资料缺的向量，请求只发往当前配置的检索模型。
- 直接将文本字符串内容导入知识库 用于定稿后自动导入、按章推演等无文件场景
- `backfillVectors`：补全或重建。探测优先用缺向量的段，这一段的向量直接存下，不多请求一段。`configured` 取当前检索模型，每次发请求前和切换前都核对。
- `probeVectors`：选择向量代须先用规范行的真实响应确认维数，指纹和距离度量不足以授权写表。（原文：Do not select a generation from fingerprint/metric alone. A real response for one canonical row establishes the only safe dimension for this operation before any table or registry write may happen.）
- `searchKnowledgeFTS`：FTS-only 检索（不需要 Embedding 配置） 用于 IPC 层在无 Embedding 模型时直接调用

### `electron/lance-database.ts`

- `openLanceDatabase`：应用打开 LanceDB 的唯一入口（eslint no-restricted-imports 兜住其他值导入）。 新表钉住 2.0 数据格式：0.41 默认格式建的表，0.22.3 能打开却一读就 panic，钉住后升级再回退仍读得回。

### `electron/rerank.ts`

- `parseOrder`：Jina/Cohere 兼容的 results[].{index, relevance_score}，按分数从高到低返回前 topN 个候选下标；不理 top_n、全部打分的服务也算成功。

### `electron/services/__tests__/vector-migration-snapshot.test.ts`

- 所有迁移持有的表和连接句柄关闭后，原来的实际根目录应可重命名。（原文：Exact roots can be renamed after all migration-owned table/connection handles close.）

### `electron/services/generation-knowledge-source.ts`

- `readStable`：稳定读取自管并关闭句柄，不得回退定位器、迁移、建表、建索引或写注册表。（原文：Owns and closes every handle. No locator fallback, migration, createTable, index, or registry write.）
- `onlyDocuments`：一个扁平的 IN 或 NOT IN，取短的一边。不能改成逐个 `!=` 再用 AND 串起来：长篇补写时上千项会让 LanceDB 原生栈溢出，直接崩掉主进程。
- `recallKnowledgeCandidates`：只读候选的 id、正文和分数，不做整篇文档的完整性核对：重排丢掉的候选不该让取材失败。
- `freezeKnowledgeCandidates`：按选中的 id 冻结段落；召回之后选中的段落变过（含作者保存了选中文档的副本）就返回 null，由调用方重新取材。
- `recallLanes`：每一道各把向量名次与字词名次按块 id 融合。分道的规则见 ADR-0063。
- `verifyGenerationKnowledge`：复核须重读精确 ID，不能重新检索或按名称追随替代文档。（原文：Re-read exact IDs, never re-search or follow a replacement by name.）

### `electron/services/knowledge-base-migration-error.ts`

- `LegacyVectorMigrationBlockedError`：迁移阻断码置于轻量模块，使 IPC 可解释错误而不提前加载 LanceDB 原生模块。（原文：A lightweight error module so IPC can map a blocked legacy migration without eagerly loading the native LanceDB knowledge-base module.）

### `electron/services/knowledge-source-gate.ts`

- `withKnowledgeSourceGate`：知识库规范变更须与短暂的来源复核及正式写入边界串行。（原文：Serializes canonical KB changes with a short source verification/formal-write boundary.）
- 脱离调用的服务商任务即使继承异步上下文，也不能继续使用已释放的门锁。（原文：Detached provider work can inherit this async context, but cannot retain a released lock.）

### `electron/services/vector-migration-snapshot.ts`

- LanceDB 返回 CommonJS 的 Arrow 实例，IPC 序列化须使用同一套运行时。（原文：LanceDB returns CommonJS Arrow instances; use that same runtime for IPC serialization.）
- `physicalManifest`：物理清单仅涵盖向量资产，SQLite 一致性和其他资产由迁移协调器负责。（原文：Only vector-owned assets. SQLite consistency and all other assets remain coordinator-owned.）
- `exportVectorStoreForMigration`：向量导出先由协调器排除其他写者并完成物理复制，绝不能连接原来源根。（原文：The coordinator owns exclusion and creates a physical copy before this call. Never connects to originalSourceRoot.）
- `verifyVectorStoreForMigration`：迁移验证只读本次尝试持有的暂存数据，不接触作者源库。（原文：Reads only attempt-owned staging, not the author's source.）
- `importVectorStoreForMigration`：向量迁入只写预建暂存根，禁止覆盖既有向量对象或调用嵌入服务。（原文：Writes only a pre-created staging root and never overwrites vector-owned objects. No embedding provider is used.）

### `electron/vector-store.ts`

- AI Novel 向量数据库封装 — 基于 LanceDB `chunks` 是始终可用的全文文本事实源。每个嵌入空间都有独立物理表，避免 不同模型、维度或距离语义的向量混写进同一 Arrow FixedSizeList。
- `chapterNumber`：章节号（可选，用于范围检索）
- `chapterTitle`：章节标题（可选，用于展示）
- `EmbeddingSpaceIdentity`：由调用方提供、且不包含密钥的嵌入模型身份。
- `VectorQuery`：查询向量只在生成它的嵌入空间里有意义，所以必须和那个空间的身份一起传。
- `EmbeddingVectors`：写入的向量同样只属于生成它的嵌入空间。
- `EmbeddingSpace`：一个可比较的向量集合及其物理表。
- `EmbeddingRebuildRound`：先据真实响应确定维数再定目标代；`missing` 是这一刻还缺向量的段，每一轮重新算。
- `connectionExposure`：连接可派生出独立表句柄，关闭连接池并不能证明全部释放，迁移要求全新进程。（原文：Exposing a Connection also permits independently owned Tables. Closing the pool cannot prove those handles were released; migration requires a fresh process.）
- `LINK_UNSUPPORTED_CODES`：能证明卷不支持硬链接的码。Windows 上 CreateHardLinkW 在 exFAT 报 ERROR_INVALID_FUNCTION，libuv 映射成 EISDIR， ERROR_NOT_SUPPORTED 映射成 ENOTSUP（win/error.c）；macOS 的 msdosfs 没有 link 操作，返回 ENOTSUP。 其余码（权限、磁盘满、句柄用尽等）与卷无关，原样报出，不引导作者搬书。
- `knowledgeStoreSupportsCommits`：LanceDB 本地提交靠硬链接（object_store 的 LocalFileSystem），exFAT、FAT32 等卷建不了硬链接，每次提交都会失败（#571）。 探测文件放在 temp：备份导出不收它，删不掉留下来也不挡导出。
- `dbPath`：项目会话撤销后仍须能够关闭该项目已缓存的连接。（原文：Closing a cached handle must still work after its DB session was revoked.）
- 只登记，不转换、更名或删除旧表。
- 原生建表失败可留下未登记空目录，仅清理精确且为空的候选，以便重试同代并保全已有数据。（原文：A native createTable failure can leave an empty unregistered directory. Removing only an empty exact candidate is safe and lets the same generation be retried without deleting any table that contains data.）
- `compensateEmbeddingWrite`：回滚只撤销本次物理写入，新代可整表清除，既有代仅删本次追加的确切行。（原文：Compensate only the physical embedding write owned by the failed operation. A newly-created generation can be dropped wholesale; a pre-existing generation must keep its table and all rows except the exact IDs appended by this operation. Keeping ownership explicit prevents cleanup from ever dropping an old or active generation.）
- 用真实向量做一次最小查询，确保“可读行”不是只有 Arrow schema 表面成立。
- 仅在表已写入、可重新打开且完整性已验证后切换 active 指针。
- `getCanonicalChunksForEmbeddingRebuild`：取全部规范文本，不选向量代；只有评测脚本 `scripts/eval/knowledge-rerank.mjs` 在用。
- `getEmbeddingProbe`：补全前取一段做真实服务商探测，优先取缺向量的段，同时给出总段数和缺失段数，供进度和失败时如实上报。
- `openEmbeddingRebuild`：定目标代并对账，返回还缺的段；一段不缺就在同一次持锁里核对完整、能查，再切换 active。
- `storeRebuiltVectors`：只写仍在规范表里、这一代还没有向量的段；目标代已被清掉或换掉就不写，报 `EMBEDDING_SPACE_CHANGED`。
- 发服务商请求前只读校验已存元数据，不能顺带推断或登记历史空间。（原文：Validate persisted metadata before the caller makes any provider request. This is intentionally read-only and does not infer/register legacy state.）
- `planIncrementalEmbedding`：只读，不登记历史空间。知识库为空但留着别的模型的代时，也只存文本。
- 先追加。若后续 canonical/vector/catalog 任一步失败，要替换的旧文档仍然存在， 回滚也只会删除本次 docId。没有指明替换谁时，不动别的文档。
- `chunkId`：以本次生成的 chunk id 精确删除，避免触碰同一 docId 的历史数据。
- `addChunks`：写入文档块到 LanceDB。 文本先后均可独立检索；带向量时仅写入匹配的版本化嵌入空间。
- 普通导入不能把新模型当作“顺手重建”。存在任何已知空间，或已有仅全文 文本但尚未显式回填时，调用方必须进入明确的 rebuild/backfill 流程。
- `addChunks` 写入成功后的收尾（清理被替换的旧文档）只有一处，仍在同一次持锁里；`replaceDocumentChunks` 另有自己的成功位置。
- `replaceDocumentChunks`：换掉这份文档的段，其余文档不动。文字没变的段带着旧向量，改动的段先走字词，等补全。活动指针只在正在用的向量表读不了时才停用。
- 新文档已持久后不能因旧文档部分清理失败而撤销，以免丢掉唯一完整副本。（原文：The new document is durable. A partial old-document cleanup must not roll it back and leave the user with no complete copy.）
- `replaceDocumentChunks`：重建索引必须保留原文档身份，确保章节 outbox 引用持续有效。（原文：Reindex the existing identity so chapter outbox references remain valid.）
- `removeDocument`：删除文档及其在所有嵌入空间中的块，不删除任何表。
- `remainingTableNames`：LanceDB 不能跨代原子删除，须证明已登记及孤立代都无残行才确认幂等结果。（原文：LanceDB cannot atomically delete across physical generations. A retry is safe only after proving that every registered and orphan generation has reached the same zero-row postcondition.）
- `clearAll`：清空整个项目知识库。该函数是用户明确触发的清空操作，因而会删除所有代际。
- `search`：统一检索入口 — 字词名次与向量名次融合；向量只来自当前 active 且身份匹配的空间，其他情况只有字词名次。
- 文件名只是标签，不当路径校验；只拒绝绝对路径，免得带出本机目录。
- `complete`：登记过的代里，已有的行逐行对得上原文就算完整，不要求段数齐：分批重建停在一半时，一份资料在正用的代里只有几段，缺的由重建补，不能因此把资料删掉重写。回填中的 building 代不看，未登记行视为崩溃残留。（2026-12-16 前要求活动和非活动代段数齐全，原文：A building generation is intentionally allowed to contain a bounded prefix while backfill is running. Active/inactive registry entries are durable completion markers; unregistered rows are crash residue.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/stage/knowledge/use-knowledge-base.ts`

- `useKnowledgeIndex`：检索索引的状态与检查重建，放在设置的检索模型页； 状态检查只读本地数据，重建会按当前检索模型补全或重建。
