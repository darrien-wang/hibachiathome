-- 全渠道统一在工作台管理（老板 2026-12-14：「其他的渠道你都帮我做一下 看看全渠道的建设进度，然后我们对应的工作台跟踪，
-- 客服跟踪的建设也要打通」「要统一在工作台管理上」「无人客服要全渠道跟进」）。
--
-- 1. sales_channels: one row per channel. How far it is built (live / in review / waiting on the owner ...),
--    its pages, the next step and who owns it, and when the desk last went through its inbox
--    (`desk patrol <key>`). The workbench 渠道 tab reads it; numbers come from leads / orders.
-- 2. Booking-platform leads (Airbnb, and Viator / GigSalad / ... once live) resolve to
--    marketplace_referral, and count as leads even with no phone or e-mail (the platform keeps those).
-- 3. The attribution sweep reads the lead an order was converted from (source_metadata.lead_id)
--    before matching by phone / e-mail. Airbnb orders have neither, so all of them had
--    landed in organic_direct / no_booking; they are re-resolved at the end.

create table if not exists public.sales_channels (
  key text primary key,
  label text not null,
  kind text not null check (kind in ('own', 'ads', 'social', 'review', 'marketplace', 'partner')),
  status text not null check (status in ('live', 'review', 'draft', 'building', 'applied', 'inquiry', 'owner_todo', 'paused', 'declined', 'planned')),
  pages jsonb not null default '[]'::jsonb,          -- [{label, url?, doc?, status?}]
  next_step text,
  next_owner text check (next_owner in ('owner', 'ads', 'desk', 'social', 'outreach', 'platform')),
  commission text,
  inbox text,                                         -- where its messages arrive, how the desk reads them
  patrol boolean not null default false,              -- the desk goes through it on the 30-minute patrol
  last_patrol_at timestamptz,
  last_patrol_by text,
  last_patrol_note text,
  lead_channels text[] not null default '{}',         -- leads.lead_channel values that are this channel
  acq_channels text[] not null default '{}',          -- lead_attribution.channel / orders.acquisition_channel values
  acq_subchannels text[] not null default '{}',       -- narrows acq_channels (marketplace_referral -> airbnb)
  sort int not null default 100,
  notes text,
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table public.sales_channels enable row level security;

insert into public.sales_channels (key, label, kind, status, pages, next_step, next_owner, commission, inbox, patrol, lead_channels, acq_channels, acq_subchannels, sort, notes) values
-- 电话 / 短信 / 邮件 are how a lead reaches us, not where it came from: no numbers of their own.
('phone_sms', '电话 / 短信 213-770-7788', 'own', 'live', '[]', null, null, null, 'desk 监听，实时', false, '{}', '{}', '{}', 10, null),
('email', '邮件 support@', 'own', 'live', '[]', null, null, null, 'desk 监听，实时', false, '{}', '{}', '{}', 11, null),
('website', '官网直接来（没追踪到来源）', 'own', 'live', '[{"label":"realhibachi.com","url":"https://www.realhibachi.com"}]', null, null, null, '表单进线索，机器首条', false, '{}', '{organic_direct,other_referral}', '{}', 12, null),
('seo', '自然搜索（Google / Bing）', 'own', 'live', '[{"label":"Search Console","url":"https://search.google.com/search-console"}]', '12/18 城市词复查', 'ads', null, null, false, '{}', '{google_organic,search_organic}', '{}', 13, null),
('ai_search', 'AI 搜索（ChatGPT 等）', 'own', 'live', '[{"label":"llms.txt","url":"https://www.realhibachi.com/llms.txt"}]', null, null, null, null, false, '{}', '{chatgpt_referral,chatgpt_ads,ai_agent}', '{}', 14, null),
('google_ads', 'Google 广告', 'ads', 'live', '[]', '12/17 判三处减预算', 'ads', null, null, false, '{}', '{google_ads}', '{}', 20, '数字看看板'),
('meta_ads', 'Meta 广告', 'ads', 'live', '[]', '12/17 判；12/20 过线最早加钱', 'ads', null, null, false, '{}', '{meta_ads}', '{}', 21, '数字看看板'),
('yelp', 'Yelp（主页 + 广告）', 'review', 'live', '[{"label":"Yelp 后台","url":"https://biz.yelp.com"}]', '12/17 判：11/21 后的询价没成交就停广告', 'ads', null, 'biz.yelp.com 询价中心 + 评价（老板 Chrome）', true, '{yelp}', '{yelp_ads,yelp_organic}', '{}', 22, null),
('google_business', 'Google 商家页', 'review', 'live', '[]', '每周一发帖（社媒会话）', 'social', null, '评价每 15 分钟同步，师傅邀评', false, '{}', '{}', '{}', 30, null),
('facebook', 'Facebook（主页 + Marketplace）', 'social', 'live', '[]', null, 'social', null, 'Business Suite 收件箱 + 主页评论（老板 Chrome）', true, '{facebook,facebook_marketplace}', '{fb_marketplace,meta_organic}', '{}', 31, null),
('instagram', 'Instagram', 'social', 'live', '[{"label":"@realhibachi","url":"https://www.instagram.com/realhibachi"}]', null, 'social', null, 'instagram.com 私信 + 评论', true, '{instagram}', '{}', '{}', 32, null),
('tiktok', 'TikTok', 'social', 'live', '[{"label":"@realhibachi","url":"https://www.tiktok.com/@realhibachi"}]', '网页发片不显示，老板在 App 里查清前先不发', 'owner', null, 'tiktok.com/messages + TikTok Studio 评论', true, '{tiktok}', '{tiktok_organic}', '{}', 33, null),
('reddit', 'Reddit', 'social', 'paused', '[]', '老板 12-08 暂停', null, null, null, false, '{}', '{}', '{}', 34, null),
('airbnb', 'Airbnb 服务', 'marketplace', 'live', '[{"label":"原页（Palm Springs 2 小时圈）","url":"https://www.airbnb.com/services/7401964","status":"live"},{"label":"洛杉矶","url":"https://www.airbnb.com/hosting/listings","status":"review"},{"label":"Big Bear","url":"https://www.airbnb.com/hosting/listings","status":"review"},{"label":"San Diego","url":"https://www.airbnb.com/hosting/listings","status":"review"},{"label":"Temecula","url":"https://www.airbnb.com/hosting/listings","status":"review"}]', '4 页审核中，过审后逐页核价格和照片', 'platform', '15%', 'airbnb.com/hosting/messages（老板 Chrome）；有 Airbnb 单的那天开场前后 1 小时每 10 分钟看', true, '{airbnb}', '{marketplace_referral}', '{airbnb}', 40, '价格含路费（从 0 英里算）'),
('viator', 'Viator（同时上 Tripadvisor、Booking、Expedia）', 'marketplace', 'owner_todo', '[{"label":"供应商注册","url":"https://supplier.viator.com/sign-up-info"},{"label":"上架资料","doc":"partnerships/16-viator-getyourguide-listing.md"}]', '老板注册供应商账号，我来填页面', 'owner', '约 20%（注册后看合同）', null, false, '{viator}', '{marketplace_referral}', '{viator}', 41, 'Tripadvisor 本身不收上门厨师，只能走 Viator'),
('getyourguide', 'GetYourGuide', 'marketplace', 'owner_todo', '[{"label":"上架资料","doc":"partnerships/16-viator-getyourguide-listing.md"}]', '老板注册供应商账号，我来填页面', 'owner', '约 25–30%（未核实）', null, false, '{getyourguide}', '{marketplace_referral}', '{getyourguide}', 42, null),
('gigsalad', 'GigSalad（免费档）', 'marketplace', 'owner_todo', '[{"label":"GigSalad","url":"https://www.gigsalad.com"},{"label":"上架资料","doc":"partnerships/15-cozymeal-gigsalad-listing.md"}]', '老板注册，我来填资料', 'owner', '成交抽 5%', null, false, '{gigsalad}', '{marketplace_referral}', '{gigsalad}', 43, '询价不能转卖给合作公司，禁止站外联系'),
('cozymeal', 'Cozymeal', 'marketplace', 'inquiry', '[{"label":"申请页","url":"https://www.cozymeal.com/become-a-chef"},{"label":"上架资料","doc":"partnerships/15-cozymeal-gigsalad-listing.md"}]', '12-14 发信问费率，抽成不超过 25% 才申请', 'outreach', '官网没写（第三方说 20–30%）', null, false, '{cozymeal}', '{marketplace_referral}', '{cozymeal}', 44, null),
('batch', 'Batch（单身派对 App）', 'marketplace', 'applied', '[{"label":"申请入口","url":"https://jointheparty.letsbatch.com"}]', '12-14 已申请；12/18 没回信就发备用信', 'outreach', '月费，价格不公开', null, false, '{batch}', '{marketplace_referral}', '{batch}', 45, '只肯签年费就不做'),
('thehostco', 'The Host Co（房东加购商店）', 'marketplace', 'inquiry', '[{"label":"thehost.co","url":"https://thehost.co"}]', '12-14 发信问条款，等回', 'outreach', '向房东抽 7%，商家端没写', null, false, '{thehostco}', '{marketplace_referral}', '{thehostco}', 46, null),
('yhangry', 'Yhangry', 'marketplace', 'paused', '[]', '12-14 回信：美国业务暂停，他们说恢复再看', null, '20%', null, false, '{}', '{}', '{}', 47, null),
('partners', '物业合作（CVG、Coachella Splash）', 'partner', 'live', '[]', '外联会话跟回信', 'outreach', '按人数阶梯 $75 起', '合作方的信不归客服', false, '{referral}', '{partner,word_of_mouth}', '{}', 50, '台账 partnerships/data/referral-partners.csv'),
('stagandhen', 'Stag & Hen（单身派对网站）', 'marketplace', 'planned', '[]', '月费类只试一个，先等 Batch', null, '$25–45/月', null, false, '{}', '{}', '{}', 60, null),
('thebash', 'The Bash', 'marketplace', 'planned', '[]', '年费类，排在后面', null, '$129/年 + 5%', null, false, '{thebash}', '{marketplace_referral}', '{thebash}', 61, null),
('nextdoor', 'Nextdoor', 'social', 'planned', '[]', '老板 12-13 排在后面', null, null, null, false, '{}', '{}', '{}', 62, null),
('thumbtack', 'Thumbtack', 'marketplace', 'declined', '[]', '按线索收钱，不管成没成单', null, null, null, false, '{}', '{}', '{}', 90, null),
('takeachef', 'Take a Chef', 'marketplace', 'declined', '[]', '一条需求最多 8 个厨师报价，客人比价', null, '20%', null, false, '{}', '{}', '{}', 91, null)
on conflict (key) do nothing;

-- Booking-platform leads are referrals from that platform, whatever page they ended on.
create or replace function public.rh_resolve_channel(p_utm_source text, p_utm_medium text, p_has_google_click boolean, p_has_openai_click boolean, p_lead_source text default null::text, p_lead_channel text default null::text)
 returns text
 language plpgsql
 immutable
as $function$
declare
  src text := lower(coalesce(trim(p_utm_source), ''));
  med text := lower(coalesce(trim(p_utm_medium), ''));
  paid boolean := med in ('cpc','ppc','paid','paidsearch','paid_search','paid-social','paid_social','cpm','display');
begin
  if coalesce(p_has_google_click, false) then return 'google_ads'; end if;
  if coalesce(p_has_openai_click, false) then return 'chatgpt_ads'; end if;
  if src <> '' then
    if src like 'google%' then return case when paid then 'google_ads' else 'google_organic' end; end if;
    if src like '%chatgpt%' or src like '%openai%' then return case when paid then 'chatgpt_ads' else 'chatgpt_referral' end; end if;
    if src in ('facebook','fb','instagram','ig','meta','facebook.com','instagram.com','l.facebook.com','m.facebook.com','lm.facebook.com','l.instagram.com') then
      return case when paid then 'meta_ads' else 'meta_organic' end;
    end if;
    if src like '%tiktok%' then return case when paid then 'tiktok_ads' else 'tiktok_organic' end; end if;
    if src like '%youtube%' or src like '%youtu.be%' then return case when paid then 'youtube_ads' else 'youtube_organic' end; end if;
    if src like '%pinterest%' or src like 'pin.it%' then return case when paid then 'pinterest_ads' else 'pinterest_organic' end; end if;
    if src like 'yelp%' then return case when paid then 'yelp_ads' else 'yelp_organic' end; end if;
    if src like 'bing%' or src in ('microsoft','microsoftads','msads') then return case when paid then 'microsoft_ads' else 'search_organic' end; end if;
    if src like 'duckduckgo%' or src like 'yahoo%' then return case when paid then 'other_ads' else 'search_organic' end; end if;
    if src like 'nextdoor%' or src like 'thumbtack%' or src like 'bark%'
       or src like '%theknot%' or src like '%weddingwire%' or src like '%zola%' or src like '%gigsalad%' or src like '%thebash%'
       or src like '%airbnb%' or src like '%viator%' or src like '%tripadvisor%' or src like '%getyourguide%'
       or src like '%cozymeal%' or src like '%letsbatch%' or src like '%thehost%' then
      return 'marketplace_referral';
    end if;
    return case when paid then 'other_ads' else 'other_referral' end;
  end if;
  if coalesce(p_lead_channel,'') in ('airbnb','viator','getyourguide','gigsalad','cozymeal','batch','thehostco','thebash','takeachef') then return 'marketplace_referral'; end if;
  if coalesce(p_lead_source,'') = 'manual_facebook' or coalesce(p_lead_channel,'') = 'facebook' then return 'fb_marketplace'; end if;
  if coalesce(p_lead_source,'') like 'referral%' or coalesce(p_lead_channel,'') = 'referral' then return 'word_of_mouth'; end if;
  if coalesce(p_lead_channel,'') = 'ai_agent' then return 'ai_agent'; end if;
  if coalesce(p_lead_channel,'') = 'platform' then return 'marketplace_referral'; end if;
  return 'organic_direct';
end $function$;

-- A conversation that started inside a platform's inbox is a lead even though the platform
-- keeps the guest's phone and e-mail (Airbnb's four won leads had not counted).
create or replace view public.lead_attribution as
 select l.id, l.full_name, l.email, l.phone, l.status, l.lead_source, l.lead_channel, l.source_page,
    l.utm_source, l.utm_medium, l.utm_campaign, l.gclid, l.wbraid, l.gbraid, l.oppref,
    l.first_seen_at, l.last_seen_at, l.merged_into,
    rh_resolve_channel(l.utm_source::text, l.utm_medium::text, l.gclid is not null or l.wbraid is not null or l.gbraid is not null, l.oppref is not null, l.lead_source::text, l.lead_channel::text) as channel,
    (l.first_seen_at at time zone 'America/Los_Angeles'::text)::date as pt_date,
    (l.phone is not null or l.email is not null or l.lead_source::text = 'yelp'::text
      or l.lead_channel::text in ('facebook','instagram','tiktok','airbnb','viator','getyourguide','gigsalad','cozymeal','batch','thehostco','thebash'))
      and l.merged_into is null and coalesce(l.first_message, ''::text) !~~* 'NOT A CUSTOMER%'::text
      and l.status::text <> 'disqualified'::text and l.price_check_at is null as counts_as_lead,
    l.heard_channel, l.heard_from, l.heard_asked_at
   from leads l;

-- The lead an order was converted from outranks a phone / e-mail match.
create or replace function public.rh_sweep_order_acquisition(p_dry_run boolean default false)
 returns table(order_no text, customer_name text, channel text, evidence text)
 language plpgsql
as $function$
declare
  o record; b record; l record;
  v_channel text; v_sub text; v_campaign text; v_evidence text;
begin
  for o in select id, orders.order_no, orders.customer_name, customer_email, customer_phone, source_ref, created_at,
                  orders.source_metadata->>'lead_id' as linked_lead
           from orders where acquisition_channel is null order by created_at loop
    v_channel := null; v_sub := null; v_campaign := null; v_evidence := null;
    select * into b from bookings where id::text = o.source_ref;
    if found and (b.utm_source is not null or b.gclid is not null or b.wbraid is not null or b.gbraid is not null or b.oppref is not null) then
      v_channel := rh_resolve_channel(b.utm_source, b.utm_medium, (b.gclid is not null or b.wbraid is not null or b.gbraid is not null), (b.oppref is not null));
      v_campaign := b.utm_campaign; v_sub := coalesce(b.utm_campaign, 'booking');
      v_evidence := format('booking %s: utm_source=%s utm_medium=%s gclid=%s oppref=%s', b.id, b.utm_source, b.utm_medium, (b.gclid is not null), (b.oppref is not null));
    end if;
    if v_channel is null and o.linked_lead is not null then
      select la.* into l from lead_attribution la where la.id::text = o.linked_lead;
      if found then
        v_channel := l.channel; v_campaign := l.utm_campaign;
        v_sub := case when l.channel <> 'marketplace_referral' then coalesce(l.utm_campaign, l.lead_source) when l.lead_channel is null or l.lead_channel = 'platform' then l.lead_source else l.lead_channel end;
        v_evidence := format('linked lead %s (%s/%s): utm_source=%s utm_medium=%s gclid=%s oppref=%s page=%s', l.id, l.lead_source, l.lead_channel, l.utm_source, l.utm_medium, (l.gclid is not null), (l.oppref is not null), l.source_page);
      end if;
    end if;
    if v_channel is null then
      select la.* into l from lead_attribution la
      where la.merged_into is null
        and ((la.email is not null and o.customer_email is not null and lower(la.email) = lower(o.customer_email))
          or (la.phone is not null and o.customer_phone is not null
              and right(regexp_replace(la.phone,'\D','','g'),10) = right(regexp_replace(o.customer_phone,'\D','','g'),10)))
        and la.first_seen_at <= o.created_at + interval '1 day'
      order by (la.utm_source is not null or la.gclid is not null or la.oppref is not null) desc, la.first_seen_at asc
      limit 1;
      if found then
        v_channel := l.channel; v_campaign := l.utm_campaign;
        v_sub := case when l.channel <> 'marketplace_referral' then coalesce(l.utm_campaign, l.lead_source) when l.lead_channel is null or l.lead_channel = 'platform' then l.lead_source else l.lead_channel end;
        v_evidence := format('lead %s (%s/%s): utm_source=%s utm_medium=%s gclid=%s oppref=%s page=%s', l.id, l.lead_source, l.lead_channel, l.utm_source, l.utm_medium, (l.gclid is not null), (l.oppref is not null), l.source_page);
      end if;
    end if;
    if v_channel is null then
      v_channel := 'organic_direct'; v_sub := coalesce(b.id::text, 'no_booking');
      v_evidence := 'no booking signals and no matching lead';
    end if;
    order_no := o.order_no; customer_name := o.customer_name; channel := v_channel; evidence := v_evidence;
    if not p_dry_run then
      update orders set acquisition_group = rh_channel_group(v_channel), acquisition_channel = v_channel,
        acquisition_subchannel = v_sub, acquisition_campaign = v_campaign,
        acquisition_notes = 'auto ' || to_char(now() at time zone 'America/Los_Angeles', 'YYYY-MM-DD') || ': ' || v_evidence,
        updated_at = now()
      where id = o.id;
      insert into order_events(order_id, actor, action, metadata)
      values (o.id, 'system:attribution_sweep', 'acquisition_resolved', jsonb_build_object('channel', v_channel, 'group', rh_channel_group(v_channel), 'subchannel', v_sub, 'campaign', v_campaign, 'evidence', v_evidence));
    end if;
    return next;
  end loop;
end $function$;

-- Numbers for the workbench 渠道 tab, one row per sales_channels key. waiting = leads whose last
-- platform message is the customer's, 30+ minutes old, still open: the desk owes them a reply.
create or replace function public.rh_sales_channel_stats()
returns table(key text, leads_30 int, leads_60 int, orders_30 int, orders_60 int, adults_60 int, quoted_60_cents bigint,
              last_in_at timestamptz, last_out_at timestamptz, waiting int)
language sql stable
as $$
  with msgs as (
    select t.lead_id, coalesce(t.raw_payload_json->>'channel', t.touchpoint_source) as ch, t.touchpoint_type, t.occurred_at,
           row_number() over (partition by t.lead_id order by t.occurred_at desc) as rn
    from lead_touchpoints t
    where t.touchpoint_type in ('channel_inbound', 'channel_outbound') and t.occurred_at > now() - interval '90 days'
  ),
  -- Wedding / directory platforms file their leads as lead_channel 'platform' + lead_source '<platform>'.
  la as (
    select la.*, case when la.lead_channel = 'platform' then la.lead_source else la.lead_channel end as plat
    from lead_attribution la where la.counts_as_lead and la.first_seen_at > now() - interval '60 days'
  )
  select c.key,
    (select count(*) from la where la.first_seen_at > now() - interval '30 days'
       and (la.plat = any(c.lead_channels) or (la.channel = any(c.acq_channels) and (cardinality(c.acq_subchannels) = 0 or la.plat = any(c.acq_subchannels)))))::int,
    (select count(*) from la
       where (la.plat = any(c.lead_channels) or (la.channel = any(c.acq_channels) and (cardinality(c.acq_subchannels) = 0 or la.plat = any(c.acq_subchannels)))))::int,
    (select count(*) from orders o where o.order_status <> 'cancelled' and o.created_at > now() - interval '30 days'
       and o.acquisition_channel = any(c.acq_channels) and (cardinality(c.acq_subchannels) = 0 or o.acquisition_subchannel = any(c.acq_subchannels)))::int,
    (select count(*) from orders o where o.order_status <> 'cancelled' and o.created_at > now() - interval '60 days'
       and o.acquisition_channel = any(c.acq_channels) and (cardinality(c.acq_subchannels) = 0 or o.acquisition_subchannel = any(c.acq_subchannels)))::int,
    (select coalesce(sum(o.guest_adult_count), 0) from orders o where o.order_status <> 'cancelled' and o.created_at > now() - interval '60 days'
       and o.acquisition_channel = any(c.acq_channels) and (cardinality(c.acq_subchannels) = 0 or o.acquisition_subchannel = any(c.acq_subchannels)))::int,
    (select coalesce(sum(o.quoted_total_cents), 0) from orders o where o.order_status <> 'cancelled' and o.created_at > now() - interval '60 days'
       and o.acquisition_channel = any(c.acq_channels) and (cardinality(c.acq_subchannels) = 0 or o.acquisition_subchannel = any(c.acq_subchannels)))::bigint,
    (select max(m.occurred_at) from msgs m where m.touchpoint_type = 'channel_inbound' and (m.ch = c.key or m.ch = any(c.lead_channels))),
    (select max(m.occurred_at) from msgs m where m.touchpoint_type = 'channel_outbound' and (m.ch = c.key or m.ch = any(c.lead_channels))),
    (select count(*) from msgs m join leads l on l.id = m.lead_id
       where m.rn = 1 and m.touchpoint_type = 'channel_inbound' and m.occurred_at < now() - interval '30 minutes'
         and m.occurred_at > now() - interval '14 days' and l.status not in ('won', 'lost', 'disqualified')
         and (m.ch = c.key or m.ch = any(c.lead_channels)))::int
  from sales_channels c;
$$;

-- Backfill (run once 2026-12-14): the four Airbnb orders had been swept to organic_direct / no_booking.
-- update orders o set acquisition_channel = null, acquisition_group = null, acquisition_subchannel = null
--   from leads l where l.id::text = o.source_metadata->>'lead_id' and l.lead_channel = 'airbnb'
--   and o.acquisition_channel = 'organic_direct' and o.acquisition_subchannel = 'no_booking';
-- select * from rh_sweep_order_acquisition(false);

-- Later on 2026-12-14 (migration sales_channels_directories): the wedding / directory platforms
-- opened in September, plus Apple Maps and the leftover directories.
insert into public.sales_channels (key, label, kind, status, pages, next_step, next_owner, commission, inbox, patrol, lead_channels, acq_channels, acq_subchannels, sort, notes) values
('zola', 'Zola（婚礼）', 'marketplace', 'live', '[{"label":"Zola 主页","url":"https://www.zola.com/wedding-vendors/wedding-catering/real-hibachi"}]', '文案还写着 setup and cleanup 和抛蛋等游戏，要改成现行口径', 'owner', '免费档', '询盘邮件 + 短信提醒到 213（desk 监听）', false, '{zola}', '{marketplace_referral}', '{zola}', 48, '9/1 上线，来过 1 单'),
('theknot', 'The Knot + WeddingWire（WeddingPro）', 'marketplace', 'live', '[{"label":"WeddingPro 后台","url":"https://pros.weddingwire.com"}]', '文案还写着 setup and cleanup 和抛蛋等游戏，要改成现行口径', 'owner', '免费档（电话网址不显示）', '询盘邮件（desk 监听）', false, '{the_knot,theknot,weddingwire}', '{marketplace_referral}', '{the_knot,theknot,weddingwire}', 49, '9/1 上线，来过 1 条线索（10/20，无效）'),
('partyslate', 'PartySlate（活动策划目录）', 'marketplace', 'live', '[]', '文案还写着 setup and cleanup 和抛蛋等游戏，要改成现行口径', 'owner', '免费', '询盘发到 support@（desk 监听）', false, '{partyslate}', '{marketplace_referral}', '{partyslate}', 51, '9/1 上线，主要是外链'),
('voyagela', 'VoyageLA（本地媒体自荐）', 'review', 'inquiry', '[]', '9/1 自荐，到 11/20 没回信，不再追', null, null, null, false, '{}', '{}', '{}', 63, null),
('apple_maps', 'Apple 地图（Apple Business Connect）', 'review', 'owner_todo', '[{"label":"Apple Business Connect","url":"https://businessconnect.apple.com"}]', '还没认领：iPhone 用户在 Apple 地图和 Siri 搜 hibachi 看不到我们；要老板用自己的 Apple ID 认领', 'owner', '免费', null, false, '{}', '{}', '{}', 31, '客人以苹果用户为主'),
('bark', 'Bark / Eventective / Patch（目录）', 'marketplace', 'planned', '[]', 'Bark 按线索收费（同 Thumbtack），不做；Eventective、Patch 只为外链，排在后面', null, null, null, false, '{}', '{}', '{}', 64, null)
on conflict (key) do nothing;

