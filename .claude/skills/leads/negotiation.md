# 谈价、竞品、大单、挽留

主手册 `SKILL.md` §5.6 是总原则（先问再让、只让一次、底线、签进链接）。这里是细节。**八成的线索没有谈判**：明码标价，要不要而已，不触发就一个字都不用。触发条件：客人报预算或说超预算、拿别家价比、61+ 或企业单、要折扣或赠品、锁单后追加要求。**人数多不是触发条件**：31–60 人照标准价报（人数阶梯 11-05 起没有了，D-1105-01），客人没推价就不让。

---

## 1. 底线（老板定，按最新）

- **人均实收**（食物部分扣完所有折扣后 ÷ 人头，不含路费和租赁）：周五/六/日和节假日 **≥$50**，周一–四 **≥$45**（10-06）。小孩算半个人头。
- **40 人以上任何一天最低 $45**（D-1009-03、D-1010-03）：周五–日低于 $50 时按**半自助**做——表演照做，菜放桌上大盘、客人自己添，50 人一位厨师；报价写明 "served family-style"。低于 $45 问老板。
- **桌椅不当让价，最多送餐具**（老板 11-19，D-1119-01「不再拿送桌椅当让价，最多送餐具」，盖过 D-1029-02）：桌椅任何时候照价 $10/位，不送、不打半价。客人压价要给东西，最多送餐具（$5/位），作为那一次让步、不叠加，按每人 $5 计入让价。前菜、面条随便送，不计。
- **不占 5–7 点高峰的单子可以多让**（老板 11-03，D-1103-01：「以后一点钟这种 不会占用高峰期5-7点的单子 可以让价」）：派对时间不碰 5–7 点（比如中午、下午 1 点开场，师傅 5 点前能收工），客人压价时可以多让一点现金或送餐具，周五–日和节假日也行。**桌椅不送**（11-19 D-1119-01 起，原来这里写的"桌椅可以送"作废）。现金让价照样守人均底线，超了问老板。
- **$599 最低消费不破**；周一–四可以作为谈判弹性让到 **$500**（09-29），不公开、不主动报，只在客人说预算卡住时作为那一个小赢，挂"今天锁"的条件；客人报 $550 就按 $550 谈，不自动让到底。**11-19 起这一步超过每单 $50 的上限，先问老板再给（D-1119-02）。**
  - **例外：能连台**（老板 11-17「能连台的时间才可以让他500」）。周五到周日也可以破，但要老板点头；只有能和同一天已有的单让同一位师傅接着做的开场时间才给这个价，别的时间一律原价。
  - **连台价报的是一段时间，不是一个点**（老板 11-18「意味着是个时间段，能够连上的时间段 而不是具体的某一点，比如这个就是2点之前都行」）。对客：`Any start time up to 2 PM on Saturday is $500 flat, travel included.` 不提别的派对和排班。锁单后订单上加一行 `--add-promo special_price=N --promo-label "Special price: $500 total" --after-minimum`（普通折扣会被最低消费吃掉），订单备注写明开场时间段是条件。这一行客人在发票上看得到：只写 Special price，不写 owner、内部编号、别的派对（11-19）。
- **每单让价上限 $50**（老板 11-19，D-1119-02；起因是让价统计：131 单实际让出约 $15,200，吃掉本来毛利约 17%）：我自己能让的，现金让价加送的餐具（按 $5/位算）合计不超过 $50，只让一次、不叠加，当场发、事后报，记 `[concession]`。
  - 不计入：周中价、送前菜、5 岁以下免费、致敬 $50 这些公开政策。回头客的 $50、说了真原因的流失 $50 是既定的，照给；这些客人再压价，另外的让价先问老板。
  - 超过 $50 的（周中让到 $500、§2.2 老阶梯的数、61+ 大单、破 $599）：先给老板一句话的建议，**等他明说**，不按 30 分钟规则。
  - 上限之内也要守上面的人均底线。
  - **不影响老客人**（老板 11-19「不要影响到老顾客」）：11-19 之前已经报给客人的价、答应过的让价、签进链接的协议、订单上已有的折扣，不管多少都照给，不用再问老板，不重谈、不收回。11/05 前的老线索自动按老价（含当时的人数折扣）照旧；回头客的 $50 照旧。上限和「桌椅不当让价」只管 11-19 以后新谈的让价。
- 例：60 人周日每人让到 $51.90 = $3,114，人均 $51.90 过了底线，但一共让了 $480，超过上限，要老板点头。
- **发票人头和师傅工钱人头不一样**（比如 12–13 岁的孩子按大人记份量、按小孩算价）：谈定的当下就 `desk chef-rule <lead> --kids all --note "…"`，锁单后订单自动带上，派工和结账都按它算；不靠事后手改工钱（老板 10-10）。

## 1.5 说贵、超预算：先讲料，再谈价（老板 10-30，D-1030-08）

老板：「我们不应该只是想办法说降价」「我们的成本天然就是比他们 45 用冷冻肉的要高」。

1. 客人说贵、说超预算、报了一个低的数：第一条不提降价，先说这个价买到什么。他没报数就接一句问预算，报了就不问：
   `Here's what goes into that price: USDA Choice beef from Costco, bought the day before and never frozen, cooked in real butter, plus our own yum yum sauce and ginger dressing, made here every week. Guests tell our chefs they love them. Is there a 2. **用料的说法**（老板 10-30）：只提牛肉，不冷冻、提前一天买。**虾都是冷冻的，不提。** 两种酱的好评来自师傅带回来的客人反馈，所以可以说 `Guests tell our chefs they love them`，不说评价里怎么写（63 条评价和客人短信里没人提到）。Costco 只在短信里说，官网照旧不写（`config/sourcing.ts`）。
只在短信里说，官网照旧不写（`config/sourcing.ts`）。
3. 不提别家。客人自己报了低价或提了别家，才用 §4 那句 `At that price it's usually frozen`。
4. 讲完他还卡在价上，才走 §2 的小赢，只让一次。
5. **他已经说了再见就停**（11-01，D-1101-02）：`Thank you but it's over our budget. Have a nice day!`、`We'll pass`、`No thanks` 这种是客气地结束，不是还价。回一条得体的话，可以带一句周中价，然后挂 14 天，不讲料、不再跟进。那位 714-334 说完 Have a nice day，隔两天我们又发了一段牛肉，站在客人那边就是不放手。

## 2. 小赢的顺序（按我们的真实成本从低到高）

1. 调日期或时间：周中价 $54.90 + 送前菜；白天场。零成本。
2. 政策内的：免费前菜、致敬计划。
3. 现金折扣，每单合计不超过 $50（D-1119-02），超过问老板。
4. 餐具最后（老板 11-19，D-1119-01）：桌椅不再当让价，照价 $10/位；客人压价要东西，最多送餐具（$5/位）。订前只是问一句桌椅不算压价，照价答。

只让一次；让了就签进链接，写清有效期（`Good through Sunday. Here's the link with that price locked in.`）。锁单后又要东西（蚕食）：报价或换回报，不白给（`Happy to add tables - $10 a guest.`）。

### 2.2 隐藏让价：老阶梯的数（老板 11-05，D-1105-01：「只作为隐藏折扣来用 你自己看着用 不放到官方口径里」）

- 按付费人头（成人 1、5–12 岁 0.5，往下取整）：15–24 −$60 · 25–30 −$90 · 31–40 −$120 · 41–50 −$150 · 51–60 −$180。61+ 照 §5。
- 只在客人推价时用（报预算、说超预算、拿别家比），算上面第 3 步的现金让价，只让一次；不主动提，不进官网、模板、自动报价。让完照样守 §1 底线。**11-19 起每一档都超过每单 $50 的上限，用之前先问老板（D-1119-02）。**
- 签进链接：`desk link deposit --lead <id> ... --flat-off 60 --deal-note "..."`。发票上印成 `Special discount (备注)`，备注是给客人看的，不写 party size；内部原因记 `[concession]`。
- 11/05 上线前来的线索，`desk link deposit --lead` 已经自动按老价，不再叠这个。

## 3. 分情况

| 情况 | 怎么做 |
|---|---|
| 没提贵、没提别家 | 不先报让步的数。f_deadline 可以开门问"什么挡着你"，他说了再按 §2 给一个 |
| 嫌贵、没提别家 | 先重新锚定（人均和餐厅 hibachi 差不多，还在你家、带表演）+ 合法杠杆：周中价、5 岁以下免费。问 `Would a Thursday work, or is it a Saturday thing?` 他报了数再按底线让 |
| 拿别家报价比 | §4 竞争流程 |
| 61+ | §5 大单 |
| 企业、淡季周中大单 | 写好建议给老板定 |

## 4. 别家报价更低

**在比价、还没报别家价的（老板 11-21，Candace 说在问几家、今天定）**：先讲包含什么、我们的料（下面第 2 条），再递 planner 让她自己布置着看：`If it helps while you compare, you can also try our party planner: party.realhibachi.com. You can set up your N guests there, pick everyone's proteins and see the total as you go.` 对外链接只写 party.realhibachi.com，不带 /order。不先让价。

1. **先问对方含什么**：`Sure, I can look at it. Does that price include 2 proteins per person, travel, and tables?` 常见：单蛋白、路费另算、桌椅另算、押金比我们高、无保险。
2. **先讲差异，不先降价**：只讲具体事实，不说"我们最好"，不点名说别家怎样。老板 10-21 定的两条：
   - **肉**：牛肉是 Costco 的 USDA Choice，前一天买、不冷冻，真黄油做；$45 一位的价位一般用冷冻牛肉，一吃就吃得出来。所以我们的食材成本就是高。
   - **sake**：很多家说带 sake 只带一点；我们带足 2 加仑给大人，很少有派对喝得完（不说 unlimited）。
   - 另外：到场承诺；持证有保险。
   例句：`Since you mentioned $45 a plate: our beef is USDA Choice from Costco, bought fresh the day before and never frozen. At that price it's usually frozen, and you can taste it. Our yum yum sauce and ginger dressing are made here every week, and we bring a full 2 gallons of sake for the adults - few parties ever finish it.`
3. **还要价再让**，底线之上自己定；低于底线问老板，一句话说清别家价和包含项。
4. **说法主动、干脆、带条件**：`I'll match that - $54.90/adult for your Saturday if we lock it today. Would you like me to send the link?` 不说 we really want your business。
5. **记情报**：`[COMP] 竞品名 / 报价 / 包含项 / 客人最后怎么定`，汇报里单列一行。价目表不因为一次让价改。

## 5. 61+ 大单（D-1010-03：desk 自己谈，不报老板；老板 11-11 再确认"你帮我谈吧，你知道我的底价的"）

- 先报标准价（人均 × 人数，自动报价给过就不重复）+ 厨师数（全套每 30 人一位；半自助每 50 人一位）。还价按 §6 一步步让，最低每人 $45；低于 $45 问老板。
- **100 人左右的底价**（老板 10-27「反正100人 我们的底价是 人均45 buffet style 自助 然后常规蛋白任选」）：每人 $45，自助（buffet）形式，常规蛋白（鸡、牛、虾、三文鱼、豆腐）任选，升级蛋白另算。客人嫌标准价贵时，这就是那一次让步，不再往下。
- 桌椅同上（D-1119-01）：大单也照价，不送、不打半价；客人压价最多送餐具。
- 三条分开发：① 报价 ② 菜单 + 派对页（每位客人自己选） ③ 锁日期链接（$9.90 押金，抵总价，12-01 起）+ 尾款怎么付（锁了之后才说）。

## 6. 谈判招式（道森《优势谈判》，短信版）

**演与不演的界线**（09-18）：姿态可以演——不急、要请示、后厨当黑脸、惊讶得比实际重；**事实不能编**——不说"只剩一个档期""另一个客户也要这天""这个价今天到期"。唯一判据：客人在这个过程里有没有因此吃亏。

| 招 | 怎么用 | 例句 |
|---|---|---|
| 先问再让 | 报数前先弄清预算、还在比谁、谁拍板 | `What's the number you're working with?` |
| 不接第一次报价 | 客人报数，停一拍先问一句 | — |
| 大惊失色 | 一句成本感叹 | `$45 a head would be under what it costs us to run a party this size.` |
| 不情愿的卖家 | 用真实存在的理由（排班、周六档） | `Let me see if I can make Saturday work.` |
| 更高权威 | "要和厨师团队核一下"，不编具体的假人 | `Let me run 35 by the chef team and come back tonight.` |
| 反制对方的更高权威 | 钉住决策权 + 问时间表 | `If it were just you, is this a go?` |
| 索取回报 | 每次让步换一样：周中日期、人数定死、今天锁、当天现金 | `I can do $55.90 if we lock 60 as the count today.` |
| 不折中 | 中间价不接，换有条件的让步 | `I can't do halfway, but I can do $X if you can Y.` |
| 让步递减 | 三步越来越小、数字不整：$59.90 → $55.90 → $53.90 → $52.99 | — |
| 收回条件 | 被反复加码时收回上一个让步 | `That rate was tied to the 60-count; at 45 it goes back to standard.` |
| 欣然接受 | 最后留一个看得见的小赢（送前菜、`I'll take care of it`） | — |
| 黑脸 | 黑脸只能是后厨、成本、排班这类抽象的东西 | `I'd love to, but the kitchen won't let me go below $52.99 for a party this size.` |

**识别客人的招**：说不出包含项的"别家 $45" → `Could you send me their quote? I'll match what's apples to apples.`；"咱们 $50 怎么样" → 不接，换条件；"要问老公/老板" → 钉住决策权；"今天定不了就找别家" → 平静报期限，不加价不降价。

每次让价备注 `[concession]`（或 `[NEGO] 让了什么 / 换了什么 / 第几步`）。

## 7. 被别家截单后的挽留（09-21，只试一次）

**什么时候用**：客人已经说不订，原因是别家更便宜或"带升级"。原因是日期改了、人数没定、家里没同意的不用这套——先问一句原因（SKILL §0），祝福收尾。

三条分开发；他刚回过话就立刻发，隔太久就别发了：

1. `Appreciate you telling me, no hard feelings at all. One thing worth knowing before it's locked in: our beef and chicken are bought fresh the day before your party, never frozen, and everything's cooked in real butter.`
2. `Seafood is the one exception. Shrimp and salmon come in frozen, ours and everyone's, because that's the only way they travel safely. I'd rather say that than pretend otherwise.`
3. `If you're open to it, could you send me what they quoted and what the upgrades are? I'll see whether I can get there for [his 59th / your party]. Our food costs more, so I may not be able to match it, but I'd rather check than assume.`

**已订的客人家里另订了一家、在两家之间选**（老板 11-19，Heather 11/29：嫂子先订了别家）：先照实答取消政策，不追。老板给的三点，可以分开说，说完就停：
- 大公司不知道来的是哪位师傅，水平差别大：`With a lot of the bigger hibachi companies you don't know which chef will show up, and the experience varies a lot from chef to chef.` 不点名哪一家。
- 点名派师傅要老板先点头（派单是老板的）：`For your party we'd send Chef Blu. More than 30 of our Google reviews mention him by name:` + Google 评价链接（`lib/gbp-sync.ts` GOOGLE_ALL_REVIEWS_URL）。数字发之前现查 `business_reviews`（11-19：106 条里 32 条提到 Blu，全 5 星）。答应了就写进订单备注和备货备注。
- 牛肉是 Costco 买的：老板说「整个南加可能也只有我们一家」，对客写成 `As far as we know, we're the only hibachi company in Southern California that does that.` 重点说牛肉（老板随后补「我们的牛肉」），虾不提。老板还说「其他的可能都是冷冻肉」：客人接着聊或问起时可以说 `Most companies cook with frozen beef. Ours is bought fresh the day before your party.` 说 most，不点名，不说成一定。

客人还在比、还没拒绝的，用前两条 + `If someone quotes you lower, please send me what they're offering and I'll see what I can do on my end.` 他回了数再动：先用交换（周中价、桌椅让价、送前菜），底线之上自己定，匹配不了就照实说、留好印象，不第二次挽留。记 `[compete]`。

## 8. 心理学，落到动作上

- **首响效应**：5 分钟内回，别等想好完美的话。
- **互惠**：先给（精确价、派对页工具），不说"如果你订我就…"。
- **二选一**：不问开放式 `when?`，问 `4 or 7?`、`Sat or Sun?`。
- **确定性**：客人买的是"这事一定成"——到场承诺、分量白纸黑字、自己的厨师。
- **真实稀缺**：只说能兑现的；"周六傍晚档最先排满"是真的就平静地说；不编"只剩一个"。
- **禀赋**：`your date`、`your chef`、`your party page`。
- **社会认同**：只用真的——Google 好评原话（`business_reviews` 表里能查到）、"大部分派对是生日"。
- **体面撤退**：不纠缠；有期限的事到期就真的放手，之前说的话才可信。
