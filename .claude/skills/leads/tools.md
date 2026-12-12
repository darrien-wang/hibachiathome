# 工具：desk 命令、接口、订单、Facebook

**一律先用 `desk`**（`scripts/desk/desk.py`，在营销仓库或它的 worktree 里跑）。它只调接口、不含规则；Cloudflare UA、Windows 编码、非 ASCII 正文、409 刹车都处理好了。**处理线索时不写临时 curl/urllib 脚本**，缺什么子命令就加进 desk。密钥只从 `.env.local` 读，不打印到对话里。

---

## desk 常用命令

```bash
python scripts/desk/desk.py next                         # 收件箱：每个待办一张完整卡（线索 + 标签 + 报价 + 全对话 + 刹车预演）
python scripts/desk/desk.py card   <手机|leadId>          # 单条卡
python scripts/desk/desk.py thread <手机|leadId>          # 只看对话（Twilio 为准，旧→新，tapback 已标）；最后一行是回复要带的 --seen
python scripts/desk/desk.py search <姓名|手机|邮箱|单号>
python scripts/desk/desk.py price  --adults 24 --kids 0 --date 2026-11-07 --zip 92780 [--tables 18 --utensils 18]   # 引擎价，禁止手算
python scripts/desk/desk.py price  --adults 7 --kids 1 --zip 92201 --date 2026-11-23 --swap filet=12 --extra lobster=3 --off 50   # 带升级：--swap 换 2 样里的一样（收差价），--extra 另加一份（$10+差价），--off 最低消费前扣的致谢
python scripts/desk/desk.py travel "<地址或 zip>"         # 里程和路费
python scripts/desk/desk.py send   <手机> --lead <id> --body-file draft.txt --seen <时间> [--force] [--voice-ok]   # 发短信；会清掉挂起，先发后挂
python scripts/desk/desk.py send   <手机> --lead <id> --body "..." --media photo.jpg --seen <时间>     # 发图（只用于回复）
python scripts/desk/desk.py email  <to> --lead <id> --subject "..." --body-file e.txt --seen <时间> [--cc x] [--attach W-9.pdf]   # 回邮件带 --seen：卡片邮件下面「回邮件带 --seen …」那一行（客人最后一封，到秒）。客人在它之后又来了邮件就不发、打出来；客人 10 分钟内来过邮件的，发之前先等 70 秒再查一遍（客人的邮件一分钟才归一次档，11-19 Sylvia 的地址就是这样被我们又要了一遍）
python scripts/desk/desk.py note   <leadId> "[SOP:f_one] ..."     # 备注标签见 SKILL §3 ⑥
python scripts/desk/desk.py hold   <leadId> <天数>                 # 等客户回；0 撤销
python scripts/desk/desk.py status <leadId> won|lost|disqualified|qualified|new
python scripts/desk/desk.py ack    <leadId> [--clear]              # 「不用回」：tapback、过时的客气话
python scripts/desk/desk.py ack    <师傅手机> [--clear]            # [chef] 那条不用回了（电话、微信说过了）；他再发新的照样进来
python scripts/desk/desk.py chef-confirm <师傅手机> [--order <单号>]   # 师傅确认了改动但没回「1」（电话里说的、回了句"收到"）：替他标成已确认
python scripts/desk/desk.py block  <leadId> --why "SEO 代理推销"     # 推销来电：以后打 213 直接挂断（不响、不建线索、不发短信），线索标无效；--clear 撤销。只拦通话里听出来是推销的号码，不按区号拦（老板 10-28）
python scripts/desk/desk.py fields <leadId> full_name="Ana" guest_count=15 city_or_zip="Granada Hills"
python scripts/desk/desk.py heard  <leadId> "客人原话" [--as friend]   # 来源（D-1010-02）
python scripts/desk/desk.py callback <leadId> --why "原话"           # 给老板 App 响铃回电
python scripts/desk/desk.py calls  <手机|leadId>                     # 来电录音列表
python scripts/desk/desk.py transcribe <手机|leadId> --last 2 [--note]   # 本机转录电话
python scripts/desk/desk.py chef-rule <leadId> --kids all --note "..."   # 发票人头和师傅工钱人头不同时
python scripts/desk/desk.py scan [--bucket D] [--no-write]          # 全池分桶（lead-scan skill）
python scripts/desk/desk.py report day|week [--date 2026-10-17]      # 日报/周报的数
```

**`send --seen`（10-26 起）**：写你读到的客人最后一条的时间，就是 `desk card` / `desk thread` 在对话下面打的那行 `回复带 --seen 2026-10-24T18:54:18-07:00` 里的值（也认 `18:54`、`10-24 18:54`，太平洋时间）。发之前 desk 自己再读一遍 Twilio 对话，客人在那条之后又发了（没带 `--seen` 时：90 秒内刚到的），就**不发**：打出那几条和新的 `--seen`，exit 2。读完，稿子还接得上就带新的 `--seen` 发，接不上就改了再发。
- `--force` 只放行服务器刹车，**不跳过这一道**；要发就得带 `--seen`。

**`send` 的文风检查（10-29 起）**：未读那道过了之后，desk 再按 `voice.md` §2 数一遍稿子：` - ` 超过 1 个、`!` 超过 1 个、emoji 超过 1 个、长破折号、`Perfect`/`Absolutely`/`Of course` 这类情绪词开头、`No rush - ` 这类反应词 + ` - ` 开头、`your 17` 指人数、括号、`voice.md` §3 和 SKILL §8 的词、客人 24 小时内说过话还 `Hi, it's Rowling`、`A $9.90 deposit locks the date` 这类对这个客人说第二次、留卡老话 `nothing is charged today`、和我上一条开头一样。分两档：✗ 那几条命中就**不发**，exit 2，改了再发，这句确实就该这么写带 `--voice-ok`；· 那几条（2 个以上 ` - `、反应词 + 短横开头、括号、和上一条开头一样）只打出来，照发。10-29 又加两条 ·：同一个开头 24 小时内已经发给 2 位别的客人、客人问了问题而第一句是客套或不沾边的短句。细则和回测见 `voice.md` §6。`--force` 不跳过这一道。拦下的和带提醒发出的都记在本机 `~/.realhibachi/desk-voice.jsonl`，`python scripts/desk/desk.py voice-log [--date YYYY-MM-DD]` 出一天的数（拦几次、哪条规则、改写几分钟、拦下 30 分钟没发出的打 ⚠），日报用。
- `HH:MM` 认那一分钟客人的第一条，同一分钟后面那条算没读；那条是 90 秒内刚到的，`HH:MM` 不算数（分不清你读过还是只看了表），要写到秒。`--seen` 对不上客人任何一条短信也不发。
- 只算客人发来的：我们自己发的（别的会话、App、机器）不算；员工号码（师傅、后勤、老板）不查。
- 读和发分两次跑，不串在同一条命令里：串着跑，等于没读。

**师傅和改单在收件箱里（11-11 起，D-1111-03）**：`desk next` 的卡片师傅排最前。
- `[chef]`：师傅发到 213 线、没人回的短信。回「1」（确认改动通知）和单独一句"好的 / 收到"不进来；他名下还有改动没确认时，"收到"会进来，由人定算不算确认（算就 `chef-confirm`）。卡片上是他从昨天起的派对和备料单状态。回他用 `desk send <师傅手机> "中文"`（员工号码不查 `--seen`、不过刹车），只说事，不提采购。15 分钟没回开始响，夜里 23–7 点不响（夜里来的 7 点起响）。
- `[chef_notice]`：改动通知发出 2 小时师傅还没回「1」。离开场不到 3 小时还没确认，系统直接给师傅本人打一次电话（中文语音，07–24 点），不再打老板 App（12-12 起）。催他回 1，或问清楚后 `chef-confirm`。
- `[chef_unsent]`：改单短信没发到师傅手上（发票应用标的：那条通知没有短信号、摘要以「【短信没发出去：」开头）。11-13 起每位师傅一场只有一条链接，改动在原链接上更新：**他的链接还能打开、改动在最上面，只是他不知道改了**（卡片写「他还不知道改了」）。一失败就进收件箱（不等 2 小时），排在师傅那几项里；离开场 3 小时以内才响（系统也会给师傅本人打一次电话，12-12 起不再打老板），23–7 点不响。卡片写「他手里现在没有能打开的备料单」的，是他从来没收到过能打开的链接（或 11-13 之前那种换了新链接的），一失败就响。先看他的手机号对不对，再请老板在工作台打开这单点「发备料单给他」重发（还是原来那条链接），发到了、或者他打开过链接，这条自己消；也可以直接打电话告诉他改了什么。他回「1」消不掉这条（他没收到）；已经从别的路告诉他了（微信、电话、当面）才 `chef-confirm`。
  同一类还有「师傅没收到备料单」（11-12 起，D-1112-01）：备料单已经发出去过的单换上新师傅，系统当场把备料单发给他；这一发被发票系统拦了、或短信没发到（号码不对、没存手机号），或者别的备料单短信退回，都一样当场进来，写着原因。这种没有改单通知可标，`chef-confirm` 消不掉：重发到了、或者他打开了链接，自己消。帮手不进来（他跟着师傅那份走）。
- 师傅卡片上每场派对后面是他手里备料单的状态：已打开（最近一次发给他之后打开过）/ 已发还没打开 / 短信没发到 / 还没发；订单改过、还没通知到他的，后面再加一句「订单改过、还没通知到他（链接不变，改动在最上面）」。11-13 起每位师傅一场只有一条链接：重发、改单通知都在原链接上更新（打开永远是订单现在的样子，改了什么在最上面），只有换下来、订单取消才作废。
- `[order_change]`：客人在派对页提交的改单，一直留到处理完，卡片上 `⚑` 那行写改了什么和客人留言。「改单等确认」= 派对当天提交、要人确认才写进订单，会响；其余的不响（11-24 起：老板「现在不要48小时好了，只要不是当天就能confirm」，发票 b87ec94；以前是 48 小时内）。派对当天之前，派对页底部按钮叫 **Confirm menu**，客人按了直接进订单；当天才变成 **Request changes**。短信里请客人提交时写按钮原名：`tap Confirm menu at the bottom of your party page`（11-24 Curtis 两天前被叫去找 "Confirm"，当时按钮写着 Request changes，他没找到）。客人还是找不到或说 "everything looks good"，desk 照派对页写进订单：`desk order plan <单号> --rows-out F` → `desk order set <单号> --guests-file F --replace-guests`。处理办法照 D-1111-01。加桌椅（套餐、单租椅子或桌子、加人数）和其他改动一样：不是派对当天的照常确认（老板 11-12：「以后你直接答应可以 只要不是当天说要的话」），当天的给老板。
- `desk scan` 的 G 桶多了「派对页和发票不一致」：一单一行、写明差在哪（发票应用的对账接口）。`desk order plan <单号>` 看派对页，`order set --guests-file` 灌进发票。

**锁单链接**（全部先签规则再缩短）
```bash
python scripts/desk/desk.py link deposit --lead <id> --adults 18 --kids 0 --city Tustin --zip 92780 --date 2026-11-07 [--time 19:00] --email <e>
python scripts/desk/desk.py link deposit ... --rate tables_chairs=5        # 桌椅半价：11-19 起不再用作让价（D-1119-01），只给以前答应过的
python scripts/desk/desk.py link deposit ... --free tables_chairs          # 免费桌椅：同上，只给以前答应过的；新的让步最多送餐具 --free utensils
python scripts/desk/desk.py link deposit ... --flat-off 60 --deal-note "why"
python scripts/desk/desk.py link deposit ... --waive-travel --deal-note "why"   # 路费老板请：单上路费 $0，里程照记（师傅照拿）
python scripts/desk/desk.py link planner --email <e> --phone <p> [--booked] --lead <id>
python scripts/desk/desk.py link short  <长链> --lead <id>
```
`--est` 只收整数。让步不要冻成总价（`agreed-total` 已停用），一律签规则（`custom-deal`），人数变了会自动重算。送前菜不要签进 `freeExtraIds`（会把那一类全退），锁单后在订单里加 `--free-item`。**每人特价（协议价）默认只有答应的东西（老板 2026-11-03）**：签 `adultRate` = 实付 + `"onlyAgreed": true`，总价就是人数 × 协议价，发票不叠人数档、送前菜、周中价（所以周中也不用再加回 $5）。老板明说要叠才不带 onlyAgreed（"可以先不加之后再加，加了就很难取消"）——那时周中特价要加回 $5 再签（发票从 $59.90 往下让）。

锁单那一刻网站自己算路费（2026-10-21 起）：按客人填的地址、和报价同一套量法（前 50 英里免费，之后 $1/英里），地址补成「街道, 城市, CA 邮编」；量不出来就用客人收到的报价里的路费。"Deposit Paid" 邮件里有一行 `Travel:` 写明怎么来的；标题带 `⚠ Travel unknown` 才需要手补 `order set --travel-miles`。电话里答应免路费的，发链接时加 `--waive-travel`（已锁的单用 `order set --travel-fee 0`）。

**订单**
```bash
python scripts/desk/desk.py order find <姓名|手机|单号>
python scripts/desk/desk.py order show <单号> [--json]         # 菜单、加购、NOTES（客人看得到）、内部备注、派工、⚠ 缺项、总价
python scripts/desk/desk.py order set  <单号> --reconcile             # 原样存一次，发票引擎按规则补上该有的（20+ 前菜、老单的人数折扣…）
python scripts/desk/desk.py order set  <单号> --date 2026-11-03 --time 18:00 --address "10756 McLennan Ave, Granada Hills, CA 91344" --dry
python scripts/desk/desk.py order set  <单号> --travel-miles 69 --travel-fee 19
python scripts/desk/desk.py order set  <单号> --proteins steak=15 chicken=15          # 只给了总数（快速模式）；只管菜，不改人数
python scripts/desk/desk.py order set  <单号> --headcount 11/1[/1] --dry             # 没有逐人名单的单改人数：大人/5–12 岁小孩[/3–4 岁免费]（快速模式、还没菜单的新单）
python scripts/desk/desk.py order set  <单号> --retier --dry                         # 老单的人数折扣那行按现在的人数重排（自查报 party size 不对时用）
python scripts/desk/desk.py order set  <单号> --guests-file rows.json [--replace-guests]   # 逐人名单 [{name, child?, little?, proteins:[...], allergy?, note?}]，每人 ≥2 种（little 的 3–4 岁可以不写）
python scripts/desk/desk.py order set  <单号> --add-extra tables_chairs=27 | edamame=1 | side_shrimp=15   # 买的加购 / 桌椅按人头 / 整桌蛋白份
python scripts/desk/desk.py order set  <单号> --add-extra canopy=6                    # 替客人租的 10×10 帐篷，$20 一顶，按顶（老板 11-19）；装车清单列出来，告诉老板去订
python scripts/desk/desk.py order set  <单号> --custom-item "Plain rice|白米饭|2|serving|0|生米每份约 3 oz"   # 订单另加（自定义项，老板 11-21）：英文名|中文名|数量|单位|单价|备注；单价 0 = 送的（账单写 On us），中文名和备注只印在备料单和备货清单上；同名再加 = 改数量/备注；--remove-custom-item "Plain rice" 去掉；中文多的用 --custom-items-file F（UTF-8，一行一项）。存完读回来核对；工作台订单弹窗「金额 · 收款」→「订单另加」也能改（老板）
关满的日子（老板 11-19 起，表 closed_dates）：`insert into closed_dates(day, note, created_by) values ('2026-12-05', '原因', 'desk')` 关；`delete from closed_dates where day = '…'` 开。关了以后：锁单页拒这一天（已锁的客人照常显示已锁）、网站自动报价短信不带锁单链接、机器不发「X 号还有档」那条，线索交给人。对客：`Saturday, Dec 5 is fully booked. Would Friday the 4th or Sunday the 6th work?`（不说别的档期空）。老板说能连台的例外：先删那一行、发链接、客人锁了再插回去。11-19 关过 12/5，一小时后老板又放开（找到新的外包公司能接），现在没有关着的日子。
python scripts/desk/desk.py order set  <单号> --free-item edamame=2                    # 送的前菜（整盘 / 整份）
python scripts/desk/desk.py order set  <单号> --free-item gyoza=11pcs                  # 按人头送饺子 / 春卷：写个数，备货单直接显示 11 个（老板 11-24：数量要在明细里，不能写备注）
python scripts/desk/desk.py order set  <单号> --free-appetizer spring_rolls --dry      # 客人挑的免费前菜（押金页默认 gyoza）
python scripts/desk/desk.py order set  <单号> --prep-note-file F [--dry]       # 备货备注（备货清单/备货单上这一单那行，300 字内，空文件=清空）：要师傅带的、要注意的写这里或订单备注（D-1112-01，短信不算数）
python scripts/desk/desk.py order set  <单号> --prep-guests 20 [--dry]         # 答应多带饭菜（老板 11-20「多带点炒饭和蔬菜，怕多来人」）：饭、蔬菜、沙拉和配的蛋、酱按 20 人备，备料单和备货清单写「备餐按 20 人（订单 15 人）」，不用再在备注里手写 oz；蛋白和价格不变；0 = 去掉
python scripts/desk/desk.py order check 2026-11-12 [--json]                 # 派对当天 07:00 核对（D-1112-01，只读；老板 11-17「把审计提前到7点，因为有时候是早台」）：每场印备货清单那行、订单备注、过敏、师傅手里的备料单，再列「别处有、订单和备货清单上没有」的要求。!! = 先补：答应的桌椅/桌布/餐具发票上是 0；过敏或「海鲜最后做」只在内部备注/线索备注里。! = 提醒：几点到、门禁、场合、只看不吃、双份、答应带的、场地、忌口。补法照每条的「改法」（订单备注 --notes-file，备货备注 --prep-note-file，桌椅餐具写成订单行）。desk order show 的 ⚠ 缺项也会列那两项 !!
python scripts/desk/desk.py order set  <单号> --deal-rate tables_chairs=5 | --deal-free tables_chairs
python scripts/desk/desk.py order set  <单号> --promo official_weekday=185 --remove-promo X --add-promo appreciation_veteran=50 --promo-label "..."
python scripts/desk/desk.py order set  <单号> --chefs 2 --grills 2 --stations "..."   # 派工计划（老板定的）
python scripts/desk/desk.py order hold <单号> --why "寿星出城，另挑日期"      # 日期待定：派对还在、日期拿掉（日历「日期待定」栏）；客人改期就用它
python scripts/desk/desk.py order redate <单号> --date 2026-11-14 [--time 18:00]   # 待定的单定了新日期
python scripts/desk/desk.py order cancel <单号> --why "客人 11/11 短信说不办了" --dry   # 取消订单，先 --dry：订单标取消、派的师傅收到中文短信并撤下、备料单作废、线索标流失
python scripts/desk/desk.py order preview <单号>
python scripts/desk/desk.py order remind <单号> --dry              # 前一天提醒，先 --dry；有 !! 缺项不发，核过才 --force
python scripts/desk/desk.py order summary <单号> [--send] [--force]   # 派对当天上午小结（老板 11-20）：我们带什么、客人备什么、现金总价，留个凭证，不问客人；默认只打印
python scripts/desk/desk.py order summary --date today [--send]       # 当天所有没取消的单，一单一段（日期也可以写 2026-11-21）
python scripts/desk/desk.py order send <单号>                      # 发票：邮件 PDF + 短信发链接，不用客人回（先自查、老板看过）
python scripts/desk/desk.py order email <单号> [--notes-reviewed]
```
- `order cancel` 要老板说了才跑，`--why` 必填（记在订单和线索上）。它不给客人发任何消息，不扣款也不退款；会说这单按哪套规矩：12/2 起的押金单打 `⚠ 押金 $9.90 … 不退`，不到 48 小时再打一行「还可以从留存卡再扣 $190（一共 $199.90）」；12/1 及以前的留卡单照旧，不到 48 小时打 `⚠ … $99 …`。扣不扣老板定，系统不扣。客人还有别的派对（没办的，或以前办过的）时线索不标流失。工作台订单弹窗「Planner · 派单」页的「取消订单」是同一个动作。改派不用另外通知：工作台 / `dispatch.py apply` 把人换下来时，收到过备料单的师傅自动收到「…那场改给别人了，你不用去，之前的备料单作废」。
- 改之前先 `--dry` 看 TOTAL；每次 `order set` 会自己拿 TOTAL 和 `desk price`（同样的大人/小孩/日期/桌椅餐具，加上订单自己的加购、优惠和路费）对一遍：对上打 `✓ total check`，差 $1 以上打一大段 `!!! TOTAL CHECK FAILED`，并写出可能的改法（`--retier`、`--promo official_weekday=…`）。存的时候订单在你读之后被改过会 409 `STALE`，什么都没存，重看再改。
- 人数一变（`--headcount` / `--guests-file` / `--add-adult` / `--add-child` / `--remove-guest`），`official_party*` 那行自动按掏钱人头换档（大人 1、5–12 岁 0.5、往下取整，档位读 `config/pricing-rules.ts` 的 `CLOSED_PARTY_LADDER`）。只有老单有这行（D-1105-01）：11/05 上线前建的、或发票上本来就带人数折扣那行的；之后建的单没有，desk 不加；61+ 不动（人工报价），订单上有 appreciation 顶替人数折扣的不加回，其他优惠一行不动。周中特价那行存的时候由发票引擎按新人数重算（每加一个大人 $5、小孩 $2.45，手改过的多送几盘照留）；同一条命令里 `--promo` 手改的照你的。
- 存完多出 `+ 引擎按规则：…`（10-24 起，D-1017-02）：该给客人的由发票引擎每次保存时补上——老单的人数折扣、周中特价、20 人以上 / 全套桌椅餐具送的前菜（连托盘，师傅单上才有）、特价规则那几行。手加的行（`--free-item` 送的盘、appreciation、custom）不动；按报价锁定的价格（as quoted / agreed total）不往上加，只在缺项里提醒。送的前菜按人头（10-30 起，规则见 answers.md）：引擎把优惠行和托盘一起调到位，总价不变；`--free-item` 送的同一种算在里面，20 人以上 / 全套该送而不够人头的，差的补在官方行上。旧单存一次才补，没补的 `!` 提醒，`--reconcile` 就行。引擎补完会重印 TOTAL 和 total check。
- `⚠ 缺项`（`order show` 末尾、`order set` 存完）是发票系统的订单检查。`!!` 拦备料单（发票工具 Send to Chef 弹清单，可 Send anyway）和 `order remind`（`--force` 才发）：该有的优惠/前菜没上、送的盘或特价送的东西订单上没有（师傅不会带）、人头优惠还按旧人数算、一周内路费没算、三天内菜单不全、派对页人数和发票对不上（三天内）。`!` 只提醒、不拦。
- 几样加购可以写在同一个 `--add-extra` 后面（`--add-extra tables_chairs=10 utensils=10`），也可以分开写几遍；10-21 之前分开写只留最后一个（Yunnie 差点只加上餐具），已改成会累加。改完照样看 `--dry` 的 TOTAL。
- 客人回短信挑免费前菜：`--free-appetizer edamame`（gyoza / edamame / spring_rolls）。托盘和优惠行（周中特价 / 20 人以上 / 全套那条，连同同一种的 `--free-item`）一起换；edamame 一盘便宜 $5，差价记在优惠行上，总价不变，引擎换前换后各算一次，总价动了就不存。同一种托盘不止一盘时按优惠行金额认送了多少（按人头后可以是 2.6 盘 = 26 个），认不出来会让你先 `--promo` 重设金额；保存时引擎再按新前菜的人头数量调到位，总价同样不变。
- 3–4 岁免费小孩：名单里写 `{"name": "Mia", "little": true}`（自动算小孩行，可以不写蛋白），desk 按名单里 little 行的个数自动加 / 改 / 删 `Little kids (3-4) @ $0 ×N`（under5_auto）那行；`--remove-guest` 拿掉一个 little 行，那行跟着减一。没有逐人名单（快速模式、还没菜单的新单）用 `--headcount` 的第三个数：`--headcount 11/1/1` = 11 大人 + 1 个 5–12 岁 + 1 个 3–4 岁，那行自动设成 ×1（`11/1/0` 拿掉；只写 `11/1` 那行不动）。只改 3–4 岁人数也这样写，大人小孩照填。不再手打 `--add-promo under5_auto=…`（× 经过命令行会乱码）。少了这行每人多收 $29.90，total check 会报；3–4 岁不算进付费人头。
- 名单只在派对页（`lp_` 计划）、订单 0 行时，师傅备料单是空的，扫描还报 `菜单空`：**催菜单前先 `desk order plan <单号>` 看派对页**，客人填好了就别催（11-01 Jere：`I filled it out online`）。`desk order plan <单号> --rows-out rows.json`，再 `order set <单号> --guests-file rows.json` 灌进去。订单上有桌椅、餐具的，行里没带会被拦下，补上 `"utensils": true` / `"tables": true`。
- 存完多出 `WARN  Planner has …, the invoice counts …. Kept …: <名字>`（10-24 起）：客人派对页上有人填过名字或点过菜，这张发票的人数没算他们；存的时候留下了，没删（只删空位）。人真来就补进发票（比如 5 岁以下的照上面加 `under5_auto` 那行），不来就请客人在派对页删掉。
- 订单 NOTES 会原样印在客人发票上：过程记录写 `orders.internal_notes`，不写 NOTES。

**派对当天上午小结（老板 2026-11-20）**：派对当天 9:00 给每位客人发一条，写清我们带什么、客人备什么、现金总价。老板原话「当天上午发就行，不需要让他们确认，反正发过去留个证据避免后续扯皮」：不打招呼、不署名、不问问题、不要客人回。
- 四行，全从订单来：①师傅几点到、几点开场（客人看得到的订单备注里写了到达时间就用它；租了桌椅提前 1 小时；都没有写 about 30 minutes early）；②We bring：蛋白份数和备货清单、备料单同一个算法（3–4 岁免费小孩不算蛋白，写 rice and veggies for the little ones），送的前菜、送的桌椅写 on us，`--prep-guests` 多备的写 with extra fried rice and veggies；③Please have ready：放灶的平地，订单上没租的桌椅、盘子餐具，自己的杯子和饮料（不提音箱、音乐、sake）；④Total：发票现算的现金尾款，付清了就没有这行，不写 balance。
- 默认只打印。`--send` 才发：走工作台发短信那条路（服务器刹车、记时间线），先过文风检查和「客人 90 秒内刚发来」；00:00–07:00 不发，只在派对当天、开场之前发。号码收不到短信（座机、打不通、退订）改从 support@ 发同样内容的邮件。发出去在线索上记 `[SOP:day_summary]` 备注。
- `--date`：当天所有没取消的单；今天已经发过的跳过；Airbnb 单（已在 Airbnb 付清）跳过，Airbnb 单订单上还挂着尾款的拦下；外包单照常以 Real Hibachi 的名义发。
- 拦下（HOLD，处理完单发这一单）：客人 24 小时内问的话我们还没回、有人还没选蛋白、订单尾款和发票现算的对不上、开场时间待定。菜单完全没定的照发（写 2 proteins for each of the N guests），desk 提醒去要菜单。单发加 `--force`：今天发过、订单改了要重发，或客人的问题在别处回过了。有拦下、刹车或没发出去的，`--send` 退出码是 2。

**电话预定的手工建单**（客人电话里定了、不留卡）：往发票系统 `https://invoice.realhibachi.com/api/integrations/v1/events` 投一个签名的 `order.deposit_paid`（HMAC-SHA256，`X-Partner-Id: official_website`，payment `card_on_file` $0）。建完要补四样：`deposit_status → paid_verified`、`source_metadata.lead_id`、`desk order set --date --time`（时区）、`--travel-miles`；人数变了用 `--headcount`（老单的人数折扣自动换档，看 `--dry` 的 total check）。11/05 上线前来的线索，event 的 `order.invoice_details` 带 `"quoted_ladder": true`（11/02 前的再带 `"quoted_closed_tier": true`），新单才会按老阶梯开出来（D-1105-01）。先例 RH-20261020-4480。

---

## 原始接口（desk 就是调这些；只在 desk 没包的时候用）

```bash
KEY=$(grep '^ADMIN_DASH_KEY=' .env.local | cut -d= -f2-)
curl -s -H "x-admin-key: $KEY" "https://www.realhibachi.com/api/admin/leads?detail=<leadId>"          # 线索 + 时间线
curl -s -H "x-admin-key: $KEY" "https://www.realhibachi.com/api/admin/sms-thread?leadId=<id>&phone=%2B1..."   # 对话（Twilio 实时）
curl -s -X POST -H "x-admin-key: $KEY" -H "Content-Type: application/json" -d '{"phone":"+1...","body":"...","leadId":"<id>"}' https://www.realhibachi.com/api/admin/sms-thread   # 发短信（进时间线）
curl -s -X POST ... -d '{"leadId":"<id>","to":"<email>","subject":"...","text":"..."}' https://www.realhibachi.com/api/admin/send-followup   # 发邮件
curl -s -X POST ... -d '{"leadId":"<id>","flatOff":60,"note":"..."}' https://www.realhibachi.com/api/admin/custom-deal   # 签让步规则
curl -s -X POST ... -d '{"url":"<长链>","leadId":"<id>"}' https://www.realhibachi.com/api/admin/short-link              # 短链（30 天）
curl -s -X POST ... -d '{"email":"...","phone":"...","booked":true}' https://www.realhibachi.com/api/admin/planner-link   # 派对页
```
- 直接调 Twilio 只用于**读**状态：`delivered` ✅；30003 手机收不到、30006 座机 → 系统自动标打不通、改邮件；30005 老问题；21703/21704/30024 是配置问题，停发报老板。
- 线索巡检（自动首响、提醒、派对前确认）由 Supabase pg_cron 每 10 分钟调 `lead-watch?consumer=cron`，机器只在 07:00–23:59 PT 发；`?dry=1` 只看不发。设置页「线索巡检」可调宽限期和开关。

---

## Facebook / Instagram（10-21 起）

- **入口**：Claude 应用内置浏览器已登录 Facebook。Business Suite 收件箱 `https://business.facebook.com/latest/inbox/all?asset_id=1278206205381427`；评论在「Facebook comments」页签，广告帖评论默认折叠，排序切到 **All comments** 再往下滚。广告帖用 facebook.com 链接打不开，只能在 Business Suite 看。
- **规矩**：公开回复、隐藏、私信每次先给老板稿子，回"发"再做；只隐藏不删除；私信里拿手机号。同行（Linh Ho Young 引流 Yaki24）捣乱：隐藏，不在评论区争。
- **主页设置**（服务区域、屏蔽词、通知、Messenger 自动回复）会被自动审批拦，交给老板点。
- **上传图片和视频**：内置浏览器传不了本地文件；老板同意后用 Claude in Chrome：用 `find` 找 `type=file` 的元素再 `file_upload`，**不要点** "Photo/video"、"Add cover photo" 本身（会弹原生文件框）。发帖会弹两个推荐：加 Call Now 按钮 → Not now；Hosting an event → Publish Original Post。做完关掉自己开的标签；主页身份留着就行，不用切回个人身份（老板 10-21）。
- **Instagram**：@realhibachi 10-21 已连到新主页（Switch Page）。Business Suite 发帖 "Post to" 默认 FB 和 IG 都勾，只发一边就取消另一个。IG 私信进 Business Suite 收件箱靠 IG App 里"允许访问消息"（已开）；收件箱 Instagram 页签显示 Disconnected 时私信进不来。网页版 IG 不能归档帖子（只能删，我们不删）。细节见记忆 realhibachi-facebook-page-moderation。
- **视频素材**：`D:\desktop\RealHibachi\video-pipeline`（`build_creatives.py` 的 PLANS，字幕不写 "setup & cleanup included"、"we bring everything"）。
