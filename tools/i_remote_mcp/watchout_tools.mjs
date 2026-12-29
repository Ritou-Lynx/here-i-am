// Watch-out M1 domain tools: private daily outline status, temporary follow-ups/todos, situational lessons,
// one-time frontend-scoped call briefs, and compact hot-injection blocks for i_context and i_chat_turn.
// Self-contained (node: imports only) so the legacy candidate builder can inline this file verbatim.
import * as woFs from 'node:fs';
import * as woPath from 'node:path';
import * as woCrypto from 'node:crypto';

export class WatchoutInputError extends Error {}
const woFail = code => { throw new WatchoutInputError(code); };
const woObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const WATCHOUT_OFFSET_MS = 8 * 3600 * 1000; // Asia/Shanghai (+08:00, no DST).
const WATCHOUT_DAY_START_HOUR = 4; // 04:00 local day boundary.
const WATCHOUT_DAY_START_MIN = WATCHOUT_DAY_START_HOUR * 60;
const WATCHOUT_END = String.fromCharCode(36);
const WATCHOUT_LIMITS = Object.freeze({
  outlineBytes: 512 * 1024,
  dayBytes: 1024 * 1024,
  lessonsBytes: 512 * 1024,
  stateBytes: 256 * 1024,
  callBriefBytes: 64 * 1024,
  workoutBytes: 128 * 1024,
  planBytes: 128 * 1024,
  planChars: 16000,
  planHistoryBytes: 256 * 1024,
  planHistory: 10,
  outlineHistoryBytes: 512 * 1024,
  outlineHistory: 15,
  overridesBytes: 256 * 1024,
  overridesHistory: 20,
  overrides: 50,
  overrideInjectItems: 10,
  overrideSuppressIds: 20,
  ptBytes: 512 * 1024,
  ptHistory: 20,
  ptSessions: 300,
  weightBytes: 512 * 1024,
  weightHistory: 20,
  weightEntries: 2000,
  leadMinutes: 5,
  outlineItems: 200,
  subItems: 50,
  stages: 50,
  redFlags: 100,
  dayItems: 200,
  dayMetrics: 100,
  lessons: 200,
  dayHistory: 30,
  lessonsHistory: 20,
  stateHistory: 20,
  workoutHistory: 15,
  workoutSteps: 20,
  appPackages: 10,
  checklistIds: 20,
  contextChars: 360,
  nudgeChars: 140,
});
export const WATCHOUT_TIERS = Object.freeze(['A', 'B', 'C']);
export const WATCHOUT_CATEGORIES = Object.freeze(['health', 'meal', 'routine', 'sleep', 'training', 'exercise', 'review', 'work', 'other']);
export const WATCHOUT_ABSENCE_CHECKS = Object.freeze(['food_lunch', 'food_dinner', 'food_breakfast']);
export const WATCHOUT_MODES = Object.freeze(['normal', 'quiet', 'sleep']);
export const WATCHOUT_ITEM_KINDS = Object.freeze(['followup', 'todo']);
export const WATCHOUT_TARGET_FRONTENDS = Object.freeze(['sesame', 'chatgpt_web', 'claude_web', 'antigravity', 'here_i_am_app', 'any']);
export const WATCHOUT_ITEM_ACTIONS = Object.freeze([
  'done', 'reopen', 'snooze', 'skip', 'add', 'update', 'delete', 'undo_last',
  'set_mode', 'wake', 'log_metric', 'set_stage',
  'workout_start', 'workout_advance', 'workout_adjust', 'workout_undo', 'workout_end',
]);
export const WATCHOUT_LESSON_ACTIONS = Object.freeze(['list', 'add', 'update', 'delete', 'undo_last', 'set_call_brief', 'clear_call_brief']);
export const WATCHOUT_LESSON_CATEGORIES = Object.freeze(['reminder', 'food_blacklist', 'food_whitelist', 'experience']);
export const WATCHOUT_WEIGHT_ACTIONS = Object.freeze(['log', 'update_latest', 'void_latest', 'delete', 'undo_last', 'list']);
export const WATCHOUT_WEIGHT_TIMINGS = Object.freeze(['morning', 'evening', 'other']);
export const WATCHOUT_PLAN_ACTIONS = Object.freeze([
  'get', 'update_plan', 'undo_plan',
  'upsert_outline_item', 'remove_outline_item', 'update_anchors', 'undo_outline',
  'add_override', 'update_override', 'remove_override', 'list_overrides', 'swap_today', 'undo_override',
  'pt_configure', 'pt_log', 'pt_update_latest', 'pt_delete', 'pt_list', 'pt_undo',
]);
export const WATCHOUT_PLAN_MODES = Object.freeze(['replace_section', 'append', 'replace_all']);
export const WATCHOUT_PT_TYPES = Object.freeze(['rehab_correction', 'core_training', 'assessment', 'other']);
const WATCHOUT_PT_TYPE_LABELS = Object.freeze({
  rehab_correction: '康复矫正',
  core_training: '核心训练',
  assessment: '评估复测',
  other: '其他训练',
});
const WATCHOUT_DEFAULT_LEAD_MINUTES = Object.freeze([60, 30, 10]);
const WATCHOUT_DEFAULT_PT_CONFIG = Object.freeze({
  package_name: '健身房康复私教',
  total_sessions: 16,
  total_cost_cny: 6750,
  cycle_note: '2次康复矫正 + 1次核心训练',
});
export const WATCHOUT_APP_PACKAGE_ALIASES = Object.freeze({
  '淘宝': Object.freeze(['com.taobao.taobao', 'com.tmall.wireless']),
  '天猫': Object.freeze(['com.taobao.taobao', 'com.tmall.wireless']),
  '网购': Object.freeze(['com.taobao.taobao', 'com.tmall.wireless']),
  '美团': Object.freeze(['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew']),
  '美团外卖': Object.freeze(['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew']),
  '饿了么': Object.freeze(['me.ele']),
  '淘宝闪购': Object.freeze(['me.ele']),
  '外卖': Object.freeze(['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew', 'me.ele']),
  '大众点评': Object.freeze(['com.dianping.v1']),
  '点评': Object.freeze(['com.dianping.v1']),
  '京东': Object.freeze(['com.jingdong.app.mall']),
  '拼多多': Object.freeze(['com.xunmeng.pinduoduo']),
  '盒马': Object.freeze(['com.wudaokou.hippo']),
  '叮咚': Object.freeze(['com.yaya.zone']),
  '叮咚买菜': Object.freeze(['com.yaya.zone']),
  '山姆': Object.freeze(['cn.samsclub.app']),
  '闲鱼': Object.freeze(['com.taobao.idlefish']),
  '支付宝': Object.freeze(['com.eg.android.AlipayGphone']),
  '微信': Object.freeze(['com.tencent.mm']),
  '飞书': Object.freeze(['com.ss.android.lark']),
  '钉钉': Object.freeze(['com.alibaba.android.rimet']),
  '小红书': Object.freeze(['com.xingin.xhs']),
  '滴滴': Object.freeze(['com.sdu.didi.psnger']),
  '12306': Object.freeze(['com.MobileTicket']),
  '携程': Object.freeze(['ctrip.android.view']),
});
const WATCHOUT_TAKEAWAY_PACKAGES = Object.freeze(['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew', 'me.ele']);
const WATCHOUT_ALIAS_KEYS_BY_LEN = Object.freeze(Object.keys(WATCHOUT_APP_PACKAGE_ALIASES).sort((a, b) => b.length - a.length));
const WATCHOUT_WORKOUT_STATUSES = Object.freeze(['active', 'completed', 'ended']);
const WATCHOUT_WORKOUT_STEP_STATUSES = Object.freeze(['pending', 'active', 'done', 'skipped']);
export const WATCHOUT_WEEKDAYS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
export const WATCHOUT_STAGE_DIRECTIONS = Object.freeze(['advance', 'regress']);

const WATCHOUT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const WATCHOUT_ANCHOR_RE = /^[A-Z][A-Z0-9_]{0,15}$/;
const WATCHOUT_LESSON_ID_RE = /^ls_[A-Za-z0-9_-]{4,40}$/;
const WATCHOUT_WEIGHT_ID_RE = /^wt_[A-Za-z0-9_-]{4,40}$/;
const WATCHOUT_OVERRIDE_ID_RE = /^ov_[A-Za-z0-9_-]{4,40}$/;
const WATCHOUT_PT_ID_RE = /^pt_[A-Za-z0-9_-]{4,40}$/;
const WATCHOUT_PKG_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const WATCHOUT_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WATCHOUT_REL_TIME_RE = /^([A-Z][A-Z0-9_]{0,15})(?:\s*([+-])\s*(0|(?:\d+h(?:\d+m)?)|(?:\d+m)))?$/;
const WATCHOUT_DAY_TOKEN_SET = new Set(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'weekday', 'weekend', 'daily', 'all']);
const WATCHOUT_OUTLINE_SCHEMAS = Object.freeze(['watchout.daily_outline.v1', 'watchout.daily_outline.v0']);
const WATCHOUT_SCHEDULED_KINDS = Object.freeze(['checklist', 'timed', 'routine']);
const WATCHOUT_RULE_KINDS = Object.freeze(['timer', 'context_lesson', 'rule']);
const WATCHOUT_MAX_LEVEL_TO_TIER = Object.freeze({call: 'A', voice: 'B', text: 'C', silent: 'C', none: 'C'});
const WATCHOUT_TIER_RANK = Object.freeze({A: 0, B: 1, C: 2});
const WATCHOUT_DEFAULT_ANCHOR_SPECS = Object.freeze({
  W: Object.freeze({fallback: Object.freeze({weekday: '08:00', weekend: '09:30'})}),
  N: Object.freeze({weekday: '12:00', weekend: 'W+4h'}),
  B: Object.freeze({fixed: '23:30'}),
});

export const WATCHOUT_COACH_GUIDE = Object.freeze({
  mode: 'full_duplex_voice_coach',
  rules: Object.freeze([
    '先落盘今日训练单防遗忘：读完 plan_markdown 并与用户确认今日微调方案（如换退阶或改重点）后，正式带第 1 组前必须先调用 watchout_item(action="workout_start", title, workout_steps, focus_note, outline_item_id?) 将整套动作单持久化；每完成一组或跳过当前动作立即调 workout_advance，中途改动作/组数/备注调 workout_adjust，误操作调 workout_undo。',
    '一步一报，绝不背菜单：每次只带 1 个动作（分左右侧的动作先带单侧），用两三句自然口语说清动作名、次数或秒数、1 个核心发力点与 1 个禁忌注意，严禁一口气念完整套清单。',
    '计数动作停下等反馈：按次数的动作说完要领立即停下等待用户做完说“好了/下一个”；若用户中途问动作细节、反馈酸痛（>3/10）或觉得难，立刻按 plan_markdown 解答或换为小幅度/等长退阶动作并用 workout_adjust 更新训练单，绝不硬推。',
    '读秒动作优先计时、无表慢数：按秒数的拉伸/支撑/呼吸动作（如 5 秒停顿、20-30 秒拉伸或支撑、4 秒吸 6 秒呼呼吸），若当前前端有可用计时工具（如 call_timer）则优先调用计时工具并报好要领；若无可用计时工具，不要说完“开始”就沉默结束当前回复，而是在同一轮回复里用很慢、平稳的语速前半程轻声提示姿态要点，后半程慢速倒数至结束，再停下等用户确认换边或下一组。',
    '练完自动打卡与记指标：整套模块通过 workout_advance 全部完成（或 workout_end(completed=true)）时，若已传 outline_item_id 会自动为对应大纲节点打卡（未绑定时补调 watchout_item(action="done")）；若大纲含训练计数指标则调 watchout_item(action="log_metric", delta=1)，并顺口询问刚才痛感评分（晨间顺带问晨僵分钟数）一并记录。',
  ]),
});

export const WATCHOUT_TOOLS = Object.freeze([
  {
    name: 'watchout_today',
    requiredScope: 'i.read',
    description: '读取随身林埃（Watch-out）今日主线状态：动态时间锚点（W 起床 / N 午间 / B 睡前）、按星期过滤后的一日大纲各项当前到点状态（upcoming/due/overdue/snoozed/done/skipped，04:00 日界，跨零点按同一日记日比较）、进阶项目当前档位、今日已记录指标与连续超阈值预警（周日或 include_weekly=true 时附带 7 日指标统计）、今日临时待跟进与随口事项、当前打扰模式（normal/quiet/sleep），以及匹配当前前端的一次性通话目的简报。当用户说“带我做早间热身/晚间核心/力量训练/睡前拉伸”等语音跟练请求，或询问某个训练动作具体做法、退阶变式与禁忌时，传 include_plan=true 一并读取私有康复/训练计划全文（plan_markdown）与全双工语音教练带练规范（coach_guide）。',
    inputSchema: {
      type: 'object',
      properties: {
        date: {type: 'string', description: 'YYYY-MM-DD（04:00 分天），默认今天。'},
        include_completed: {type: 'boolean', description: '是否包含已完成/已跳过的事项，默认 true。'},
        include_weekly: {type: 'boolean', description: '是否附带过去 7 天（含目标日）指标统计，周日默认自动开启。'},
        include_plan: {type: 'boolean', description: '语音带练/跟练早晚热身、核心、力量、睡前拉伸或询问具体动作做法与禁忌时设为 true，返回私有训练计划全文 plan_markdown 与一步一报带练规范 coach_guide。'},
      },
      additionalProperties: false,
    },
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  {
    name: 'watchout_item',
    requiredScope: 'i.write',
    description: '操作今日注意事项、起床锚点、每日追踪指标、训练进阶档位、动态语音训练单、临时待跟进与打扰模式：done（打卡完成）、reopen（重开）、snooze（推迟 5..720 分钟，默认 20）、skip（今日跳过/放弃）、wake（记录今日起床时间并立即重算 W/N 动态锚点）、log_metric（记录或按 delta 累加今日指标数值）、set_stage（按达标手动升降进阶项目档位）、workout_start（确认并持久化今日训练动作单）、workout_advance（推进一组或 skip_step 跳过当前动作，全部练完自动打卡关联大纲项）、workout_adjust（中途改 focus_note、replace_step 替换动作或 append_step 追加动作）、workout_undo（撤回上一步训练变更）、workout_end（手动结束训练，completed=true 时自动打卡关联大纲项）、add（新增临时跟进或随口待办）、update/delete（修改或删除临时项）、set_mode（切换 normal/quiet/sleep 模式）、undo_last（撤回上一条日历/档位变更）。done/reopen/snooze/skip 可传 id 或 query 按标题子串唯一匹配。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {type: 'string', enum: [...WATCHOUT_ITEM_ACTIONS], description: '操作类型。'},
        id: {type: 'string', maxLength: 64, description: '大纲项 id 或临时项 id（wo_ 开头）。'},
        query: {type: 'string', maxLength: 160, description: '不传 id 时按标题子串唯一匹配（支持 done/reopen/snooze/skip/delete）。'},
        title: {type: 'string', maxLength: 160, description: '临时事项标题（add 时必填，update 时可选）或 workout_start 训练名称。'},
        kind: {type: 'string', enum: [...WATCHOUT_ITEM_KINDS], description: '临时项类型：followup（默认，待跟进）或 todo。'},
        tier: {type: 'string', enum: [...WATCHOUT_TIERS], description: '重要度档位：A / B（默认）/ C。'},
        minutes: {type: 'integer', minimum: 5, maximum: 1440, description: 'snooze 推迟分钟数（5..720，默认 20）或 set_mode 持续分钟数（5..1440）。'},
        due_in_minutes: {type: 'integer', minimum: 1, maximum: 1440, description: '多少分钟后到期（1..1440），与 due_at 二选一。'},
        due_at: {type: 'string', description: '到期 ISO 时间；update 传空字符串可清除。'},
        trigger_event: {type: 'string', maxLength: 120, description: '触发事件描述（如“到公司”）；update 传空字符串可清除。'},
        note: {type: 'string', maxLength: 300, description: '备注（≤300 字）。'},
        mode: {type: 'string', enum: [...WATCHOUT_MODES], description: 'set_mode 目标模式：normal / quiet / sleep。'},
        time: {type: 'string', description: 'wake 起床时间（HH:MM），不传默认当前本地时间。'},
        metric: {type: 'string', maxLength: 64, description: 'log_metric 指标键名（如 warmup_minutes、stretch_count）。'},
        value: {type: 'number', description: 'log_metric 直接设定的今日指标值（与 delta 二选一）。'},
        delta: {type: 'number', description: 'log_metric 在今日当前值基础上累加的增量（如每次拉伸后传 1，与 value 二选一）。'},
        stage_key: {type: 'string', maxLength: 64, description: 'set_stage 进阶项目键名（如 strength、core）。'},
        stage_index: {type: 'integer', minimum: 0, maximum: 49, description: 'set_stage 0-based 目标阶段序号（与 direction 二选一）。'},
        direction: {type: 'string', enum: [...WATCHOUT_STAGE_DIRECTIONS], description: 'set_stage 升降方向：advance（前进一档）或 regress（退回上一档）。'},
        focus_note: {type: 'string', maxLength: 240, description: 'workout_start/workout_adjust 今日身体状态与侧重备注（如“今天腰比较僵，重点控腰放松”）。'},
        outline_item_id: {type: 'string', maxLength: 64, description: 'workout_start 可选关联的一日大纲节点 id（整套练完时自动将该大纲项打卡 done）。'},
        workout_steps: {
          type: 'array',
          maxItems: 20,
          description: 'workout_start 确认后的当次训练动作列表（1..20 项）。',
          items: {
            type: 'object',
            properties: {
              title: {type: 'string', maxLength: 120},
              sets: {type: 'integer', minimum: 1, maximum: 10},
              reps: {type: 'string', maxLength: 40},
              duration_seconds: {type: 'integer', minimum: 5, maximum: 1800},
              cue: {type: 'string', maxLength: 200},
            },
            required: ['title'],
            additionalProperties: false,
          },
        },
        step_index: {type: 'integer', minimum: 0, maximum: 19, description: 'workout_adjust 目标动作序号（0-based，默认当前动作）。'},
        replace_step: {
          type: 'object',
          description: 'workout_adjust 原地替换目标动作（如换为退阶动作或改组数/秒数）。',
          properties: {
            title: {type: 'string', maxLength: 120},
            sets: {type: 'integer', minimum: 1, maximum: 10},
            reps: {type: 'string', maxLength: 40},
            duration_seconds: {type: 'integer', minimum: 5, maximum: 1800},
            cue: {type: 'string', maxLength: 200},
          },
          required: ['title'],
          additionalProperties: false,
        },
        append_step: {
          type: 'object',
          description: 'workout_adjust 在训练单末尾追加一个动作。',
          properties: {
            title: {type: 'string', maxLength: 120},
            sets: {type: 'integer', minimum: 1, maximum: 10},
            reps: {type: 'string', maxLength: 40},
            duration_seconds: {type: 'integer', minimum: 5, maximum: 1800},
            cue: {type: 'string', maxLength: 200},
          },
          required: ['title'],
          additionalProperties: false,
        },
        skip_step: {type: 'boolean', description: 'workout_advance 为 true 时跳过当前动作剩余组数直接进入下一动作。'},
        completed: {type: 'boolean', description: 'workout_end 是否按已完成收尾（true 时若绑定了 outline_item_id 会自动打卡大纲节点）。'},
        date: {type: 'string', description: '目标日记日（04:00 分天），默认今天。'},
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  {
    name: 'watchout_lesson',
    requiredScope: 'i.write',
    description: '管理情境教训与经验规则（支持 category 分类：reminder 常规提醒默认 / food_blacklist 忌口避坑 / food_whitelist 推荐安全食物 / experience 个人经验教训；支持传 app_names 中文应用名如“淘宝/美团/饿了么/外卖/大众点评/京东/小红书”自动映射 Android 包名，未传包名且无定时 time 时也会从 trigger 自动识别关键词绑定包名，其中忌口/白名单默认绑定主流外卖 App，显式传 app_packages: [] 可保持空；也支持设可选 time + days 作为每日/按星期的 C 档轻量周期提醒，支持 list/add/update/delete/undo_last）以及设置或清除带 target_frontend 与 TTL 的一次性通话目的简报（set_call_brief / clear_call_brief）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {type: 'string', enum: [...WATCHOUT_LESSON_ACTIONS], description: '操作类型，默认 list。'},
        id: {type: 'string', maxLength: 44, description: '教训 id（ls_ 开头），update/delete 时必填。'},
        trigger: {type: 'string', maxLength: 120, description: '触发情境（1..120 字），add 时必填。'},
        advice: {type: 'string', maxLength: 240, description: '提醒建议（1..240 字），add 时必填。'},
        category: {type: 'string', enum: [...WATCHOUT_LESSON_CATEGORIES], default: 'reminder', description: '教训分类：reminder（常规提醒，默认）、food_blacklist（忌口避坑）、food_whitelist（安全白名单）、experience（个人经验教训）。'},
        app_packages: {type: 'array', maxItems: 10, items: {type: 'string', maxLength: 128}, description: '可选绑定的 Android 应用包名列表（最多 10 个）；显式传 [] 可保留空。'},
        app_names: {type: 'array', maxItems: 10, items: {type: 'string', maxLength: 40}, description: '可选中文应用名/关键词列表（如 ["淘宝", "美团"] 或包名），自动解析并去重合并为 Android 包名。'},
        cooldown_minutes: {type: 'integer', minimum: 0, maximum: 10080, description: '冷却分钟数（0..10080，默认 720）。'},
        enabled: {type: 'boolean', description: '是否启用，默认 true。'},
        time: {type: 'string', maxLength: 32, description: '可选轻量定时触发时间（如 "09:20" 或相对起床锚点 "W+20m"）；update 传空字符串可清除。'},
        days: {type: 'array', maxItems: 14, items: {type: 'string', maxLength: 16}, description: '可选生效星期列表（如 ["weekday"] 或 ["mon","wed","fri"]，不传且设了 time 时默认每天生效；update 传空数组 [] 可清除）。'},
        linked_event: {type: 'string', maxLength: 60, description: '可选关联的日程关键词（如“游泳”、“私教”）；仅当今日有效大纲或临时事项中存在未完成/未跳过的匹配日程时才触发前置提醒；update 传空字符串可清除。'},
        lead_minutes: {type: 'array', maxItems: 5, items: {type: 'integer', minimum: 1, maximum: 720}, description: '配合 linked_event 使用的前置提醒分钟数列表（如 [60, 30, 10] 表示日程开始前 60/30/10 分钟提醒装包与核对物品）；update 传空数组 [] 可清除。'},
        include_disabled: {type: 'boolean', description: 'list 时是否包含已禁用教训，默认 true。'},
        target_frontend: {type: 'string', enum: [...WATCHOUT_TARGET_FRONTENDS], description: 'set_call_brief 目标前端（默认 any）。'},
        purpose: {type: 'string', maxLength: 400, description: 'set_call_brief 通话目的（1..400 字）。'},
        checklist_ids: {type: 'array', maxItems: 20, items: {type: 'string', maxLength: 64}, description: 'set_call_brief 关联事项 id 列表。'},
        opening_hint: {type: 'string', maxLength: 240, description: 'set_call_brief 可选开场白提示。'},
        ttl_minutes: {type: 'integer', minimum: 1, maximum: 30, description: 'set_call_brief 有效分钟数（1..30，默认 5）。'},
      },
      additionalProperties: false,
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  {
    name: 'watchout_plan',
    requiredScope: 'i.write',
    description: '管理三层可编辑计划与课程账本：1) 康复基线 plan.md（get/update_plan/undo_plan，支持按标题 replace_section、append 或 replace_all）；2) 每日大纲 outline.json（upsert_outline_item/remove_outline_item/update_anchors/undo_outline）；3) 短期自动过期排程覆写与今日临时调整（add_override/update_override/remove_override/list_overrides/swap_today/undo_override，end_date 过期后自动失效，swap_today 可一键跳过今日某项并注入今日临时日程）；4) 康复私教课账本（pt_configure/pt_log/pt_update_latest/pt_delete/pt_list/pt_undo，pt_log 返回可直接追加飞书日记的 diary_markdown）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {type: 'string', enum: [...WATCHOUT_PLAN_ACTIONS], description: '操作类型。'},
        date: {type: 'string', description: '目标日期 YYYY-MM-DD（04:00 日界），默认今天。'},
        id: {type: 'string', maxLength: 64, description: '大纲项 id、覆写 id（ov_ 开头）或私教记录 id（pt_ 开头）。'},
        title: {type: 'string', maxLength: 160, description: '覆写标题（add_override 必填，swap_today 可选）。'},
        plan_mode: {type: 'string', enum: [...WATCHOUT_PLAN_MODES], description: 'update_plan 模式：replace_section / append / replace_all。'},
        section_heading: {type: 'string', maxLength: 160, description: 'update_plan 按标题局部替换时的 Markdown 标题关键词。'},
        content: {type: 'string', maxLength: 16000, description: 'update_plan 写入的 Markdown 内容（1..16000 字）。'},
        outline_item: {
          type: 'object',
          description: 'upsert_outline_item 大纲节点对象。',
          properties: {
            id: {type: 'string', maxLength: 64},
            kind: {type: 'string', maxLength: 32},
            title: {type: 'string', maxLength: 160},
            tier: {type: 'string', enum: [...WATCHOUT_TIERS]},
            max_level: {type: 'string', maxLength: 16},
            time: {type: 'string', maxLength: 32},
            window_end: {type: 'string', maxLength: 32},
            days: {type: 'array', maxItems: 14, items: {type: 'string', maxLength: 16}},
            category: {type: 'string', maxLength: 32},
            sub_items: {type: 'array', maxItems: 50, items: {type: 'string', maxLength: 240}},
            notes: {type: 'string', maxLength: 1000},
            enabled: {type: 'boolean'},
            progression_key: {type: 'string', maxLength: 64},
            absence_check: {type: 'string', maxLength: 64},
          },
          required: ['id', 'title'],
          additionalProperties: false,
        },
        wake_weekday: {type: 'string', maxLength: 5, description: 'update_anchors 工作日起床默认时间 HH:MM。'},
        wake_weekend: {type: 'string', maxLength: 5, description: 'update_anchors 周末起床默认时间 HH:MM。'},
        noon_weekday: {type: 'string', maxLength: 5, description: 'update_anchors 工作日午间锚点 HH:MM。'},
        bed_fixed: {type: 'string', maxLength: 5, description: 'update_anchors 固定睡前锚点 HH:MM。'},
        start_date: {type: 'string', description: '覆写起始日期 YYYY-MM-DD（含），默认今天。'},
        end_date: {type: 'string', description: '覆写结束日期 YYYY-MM-DD（含），过期后自动失效。'},
        days: {type: 'array', maxItems: 14, items: {type: 'string', maxLength: 16}, description: '覆写生效星期过滤（如 ["wed","fri"] 或 ["weekday"]）；update 传 [] 可清除。'},
        blocked_window: {
          type: 'object',
          description: '被占用时间窗（如在岗通勤 08:00-18:00），期间训练/运动类大纲项平移到 shift_to 或当日隐藏。',
          properties: {
            start: {type: 'string', maxLength: 5},
            end: {type: 'string', maxLength: 5},
            shift_to: {type: 'string', maxLength: 5},
          },
          required: ['start', 'end'],
          additionalProperties: false,
        },
        suppress_item_ids: {type: 'array', maxItems: 20, items: {type: 'string', maxLength: 64}, description: '匹配日隐藏的大纲项 id 列表；update 传 [] 可清除。'},
        inject_items: {
          type: 'array',
          maxItems: 10,
          description: '匹配日临时注入大纲的日程列表；update 传 [] 可清除。',
          items: {
            type: 'object',
            properties: {
              id: {type: 'string', maxLength: 64},
              title: {type: 'string', maxLength: 160},
              time: {type: 'string', maxLength: 32},
              window_end: {type: 'string', maxLength: 32},
              tier: {type: 'string', enum: [...WATCHOUT_TIERS]},
              category: {type: 'string', maxLength: 32},
              sub_items: {type: 'array', maxItems: 50, items: {type: 'string', maxLength: 240}},
              notes: {type: 'string', maxLength: 400},
            },
            required: ['title'],
            additionalProperties: false,
          },
        },
        enabled: {type: 'boolean', description: '覆写是否启用，默认 true。'},
        include_expired: {type: 'boolean', description: 'get/list_overrides 是否包含已过期覆写，默认 true。'},
        skip_item_ids: {type: 'array', maxItems: 20, items: {type: 'string', maxLength: 64}, description: 'swap_today 今日跳过的大纲项 id 列表。'},
        skip_query: {type: 'string', maxLength: 160, description: 'swap_today 按标题子串跳过今日匹配大纲项（如“游泳”）。'},
        add_item: {
          type: 'object',
          description: 'swap_today 今日临时注入的日程项（自动生成仅当日有效的覆写）。',
          properties: {
            id: {type: 'string', maxLength: 64},
            title: {type: 'string', maxLength: 160},
            time: {type: 'string', maxLength: 32},
            window_end: {type: 'string', maxLength: 32},
            tier: {type: 'string', enum: [...WATCHOUT_TIERS]},
            category: {type: 'string', maxLength: 32},
            sub_items: {type: 'array', maxItems: 50, items: {type: 'string', maxLength: 240}},
            notes: {type: 'string', maxLength: 400},
          },
          required: ['title'],
          additionalProperties: false,
        },
        package_name: {type: 'string', maxLength: 80, description: 'pt_configure 课程包名称。'},
        total_sessions: {type: 'integer', minimum: 1, maximum: 200, description: 'pt_configure 总课次（默认 16）。'},
        total_cost_cny: {type: 'number', minimum: 0, maximum: 1000000, description: 'pt_configure 课程总费用（元，默认 6750）。'},
        cycle_note: {type: 'string', maxLength: 160, description: 'pt_configure 课程节奏说明（默认“2次康复矫正 + 1次核心训练”）。'},
        session_number: {type: 'integer', minimum: 1, maximum: 200, description: 'pt_log 课程序号（不传自动递增）。'},
        session_type: {type: 'string', enum: [...WATCHOUT_PT_TYPES], description: 'pt_log 课程类型：rehab_correction / core_training / assessment / other。'},
        coach_focus: {type: 'string', maxLength: 300, description: 'pt_log 教练本次调整重点/动作主题。'},
        movements: {type: 'string', maxLength: 600, description: 'pt_log 具体训练动作与组数/发力细节。'},
        feeling: {type: 'string', maxLength: 600, description: 'pt_log 训练过程与课后身体感受。'},
        pain_score: {type: 'number', minimum: 0, maximum: 10, description: 'pt_log 痛感评分（0..10）。'},
        homework: {type: 'string', maxLength: 400, description: 'pt_log 教练交代的课后注意事项或家庭作业。'},
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  {
    name: 'weight_trend',
    requiredScope: 'i.read',
    description: '读取每日体重台账与趋势序列（04:00 分天）：包含今日记录、最新/前一次对比差值、7 日与 30 日均值、周期极值，以及按日升序去重的 daily_series（供图表直接渲染）。',
    inputSchema: {
      type: 'object',
      properties: {
        days: {type: 'integer', minimum: 1, maximum: 365, description: '查询天数窗口（1..365），默认 30。'},
        date: {type: 'string', description: '截止日期 YYYY-MM-DD（04:00 分天），默认今天。'},
      },
      additionalProperties: false,
    },
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  {
    name: 'weight_log',
    requiredScope: 'i.write',
    description: '记录与维护每日体重台账（04:00 分天）：支持 log（记录）、update_latest（修改最新一条或指定日期最新一条）、void_latest（撤销最新一条或指定日期最新一条）、delete（按 id 删除）、undo_last（撤回上一步体重变更）、list（查看指定天数序列与趋势）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {type: 'string', enum: [...WATCHOUT_WEIGHT_ACTIONS], description: '操作类型，默认 log。'},
        weight_kg: {type: 'number', minimum: 20, maximum: 300, description: '体重（kg，20..300，保留 2 位小数）；log 时必填。'},
        date: {type: 'string', description: '日记日 YYYY-MM-DD（04:00 分天），默认今天。'},
        timing: {type: 'string', enum: [...WATCHOUT_WEIGHT_TIMINGS], description: '称重时段：morning（默认）/ evening / other。'},
        body_fat_pct: {type: 'number', minimum: 3, maximum: 70, description: '可选体脂率（%，3..70，保留 1 位小数）。'},
        note: {type: 'string', maxLength: 160, description: '可选备注（≤160 字）；update_latest 传空字符串可清除。'},
        id: {type: 'string', maxLength: 44, description: '体重记录 id（wt_ 开头），delete 时必填。'},
        days: {type: 'integer', minimum: 1, maximum: 365, description: 'list 时查询天数（1..365），默认 30。'},
      },
      additionalProperties: false,
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
]);
export const WATCHOUT_TOOL_NAMES = Object.freeze(WATCHOUT_TOOLS.map(tool => tool.name));

export function loadWatchoutConfig(stateDir) {
  let text;
  try { text = woFs.readFileSync(woPath.resolve(stateDir, 'watchout.json'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('watchout_config_invalid'); }
  try {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!woObject(value) || Object.keys(value).length !== 2 || value.format !== 'watchout-v1'
      || typeof value.watchout_dir !== 'string' || !woPath.isAbsolute(value.watchout_dir)
      || woPath.resolve(value.watchout_dir) !== value.watchout_dir || value.watchout_dir.includes('\0')) throw new Error();
    return {format: value.format, watchout_dir: value.watchout_dir};
  } catch { throw new Error('watchout_config_invalid'); }
}

// ---------- time (+08:00 fixed, 04:00 day boundary, cross-midnight logical minutes) ----------
const woPad = value => String(value).padStart(2, '0');
function woLocal(ms) {
  const d = new Date(ms + WATCHOUT_OFFSET_MS);
  return {
    date: `${d.getUTCFullYear()}-${woPad(d.getUTCMonth() + 1)}-${woPad(d.getUTCDate())}`,
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    time: `${woPad(d.getUTCHours())}:${woPad(d.getUTCMinutes())}`,
  };
}
const woIsoLocal = ms => new Date(ms + WATCHOUT_OFFSET_MS).toISOString().slice(0, 19) + '+08:00';
export const watchoutValidDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
export const watchoutDayOf = ms => woLocal(ms - WATCHOUT_DAY_START_HOUR * 3600 * 1000).date;
const woValidTime = value => typeof value === 'string' && WATCHOUT_TIME_RE.test(value);
const woWeekdayOf = dateStr => WATCHOUT_WEEKDAYS[new Date(dateStr + 'T00:00:00Z').getUTCDay()];
const woIsWeekend = weekday => weekday === 'sat' || weekday === 'sun';
const woAddDays = (dateStr, deltaDays) => new Date(Date.parse(dateStr + 'T00:00:00Z') + deltaDays * 86400000).toISOString().slice(0, 10);
const woRoundMetric = num => Math.round(num * 10000) / 10000;
const woRound2 = num => Math.round(num * 100) / 100;
const woRound1 = num => Math.round(num * 10) / 10;
function woLogicalMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const raw = h * 60 + m;
  return raw < WATCHOUT_DAY_START_MIN ? raw + 1440 : raw;
}
function woAddMinutesToTime(hhmm, offsetMinutes) {
  const [h, m] = hhmm.split(':').map(Number);
  const total = (((h * 60 + m + offsetMinutes) % 1440) + 1440) % 1440;
  return `${woPad(Math.floor(total / 60))}:${woPad(total % 60)}`;
}
function woParseTimeExpr(rawExpr) {
  if (typeof rawExpr !== 'string') return null;
  const expr = rawExpr.trim();
  if (woValidTime(expr)) return {kind: 'fixed', hhmm: expr, expr};
  const m = expr.match(WATCHOUT_REL_TIME_RE);
  if (!m) return null;
  const anchor = m[1];
  let minutes = 0;
  if (m[3] && m[3] !== '0') {
    const hm = m[3].match(/^(?:(\d+)h)?(?:(\d+)m)?$/);
    if (!hm || (!hm[1] && !hm[2])) return null;
    minutes = Number(hm[1] ?? 0) * 60 + Number(hm[2] ?? 0);
  }
  if (minutes > 1440) return null;
  if (m[2] === '-') minutes = -minutes;
  return {kind: 'relative', anchor, offset_minutes: minutes, expr};
}
function woNormalizeDays(rawDays) {
  if (rawDays === undefined || rawDays === null) return null;
  const list = Array.isArray(rawDays)
    ? rawDays
    : (typeof rawDays === 'string' ? rawDays.split(/[,/\s|+]+/).filter(Boolean) : null);
  if (!list || list.length === 0 || list.length > 14) woFail('watchout_outline_invalid');
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') woFail('watchout_outline_invalid');
    const tok = item.trim().toLowerCase();
    if (!WATCHOUT_DAY_TOKEN_SET.has(tok)) woFail('watchout_outline_invalid');
    if (!out.includes(tok)) out.push(tok);
  }
  return out;
}
function woMatchesWeekday(days, weekday) {
  if (!days || days.length === 0) return true;
  if (days.includes('daily') || days.includes('all') || days.includes(weekday)) return true;
  return woIsWeekend(weekday) ? days.includes('weekend') : days.includes('weekday');
}
function woSplitDayAndTimeExpr(rawTime) {
  if (rawTime === undefined || rawTime === null) return {inlineDays: null, parsedTime: null};
  if (typeof rawTime !== 'string') woFail('watchout_outline_invalid');
  const trimmed = rawTime.trim();
  const direct = woParseTimeExpr(trimmed);
  if (direct) return {inlineDays: null, parsedTime: direct};
  const sp = trimmed.search(/\s+/);
  if (sp <= 0) woFail('watchout_outline_invalid');
  const inlineDays = woNormalizeDays(trimmed.slice(0, sp));
  const parsedTime = woParseTimeExpr(trimmed.slice(sp).trim());
  if (!parsedTime) woFail('watchout_outline_invalid');
  return {inlineDays, parsedTime};
}
function woValidIso(value) {
  if (typeof value !== 'string' || !watchoutValidDate(value.slice(0, 10))) return false;
  const m = value.match(/^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/);
  return Boolean(m) && Number(m[1]) < 24 && Number(m[2]) < 60 && Number(m[3]) < 60
    && (m[4] === 'Z' || (Number(m[5]) <= 14 && Number(m[6]) < 60 && (Number(m[5]) !== 14 || Number(m[6]) === 0)))
    && Number.isFinite(Date.parse(value));
}
const woClip = (text, max) => {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
};
const woCapBlock = (text, max) => {
  const chars = [...String(text ?? '')];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
};
function woCleanText(value, min, max, errorCode) {
  if (typeof value !== 'string' || value.includes('\0')) woFail(errorCode);
  const text = value.replace(/\s+/g, ' ').trim();
  const len = [...text].length;
  if (len < min || len > max) woFail(errorCode);
  return text;
}
function woOptionalText(value, max, errorCode) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || value.includes('\0')) woFail(errorCode);
  const text = value.replace(/\s+/g, ' ').trim();
  if ([...text].length > max) woFail(errorCode);
  return text || null;
}

// ---------- filesystem: strict symlink/junction interception + atomic write ----------
const woSamePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function woCheckSegment(part) {
  if (typeof part !== 'string' || !part || part === '.' || part === '..' || /[/\\\0]/.test(part)) {
    woFail('watchout_path_forbidden');
  }
}
function woVerifyRoot(root) {
  let stat, realRoot;
  try { stat = woFs.lstatSync(root); } catch { woFail('watchout_unavailable'); }
  if (stat.isSymbolicLink() || !stat.isDirectory()) woFail('watchout_path_forbidden');
  try { realRoot = woFs.realpathSync.native(root); } catch { woFail('watchout_unavailable'); }
  return realRoot;
}
function woEntry(root, parts, kind, {missing = 'null'} = {}) {
  const realRoot = woVerifyRoot(root);
  let current = root, stat;
  const walked = [];
  for (const part of parts) {
    woCheckSegment(part);
    walked.push(part);
    current = woPath.join(current, part);
    try { stat = woFs.lstatSync(current); }
    catch (error) {
      if (error.code === 'ENOENT' && missing === 'null') return null;
      woFail('watchout_unavailable');
    }
    if (stat.isSymbolicLink()) woFail('watchout_path_forbidden');
    let resolved;
    try { resolved = woFs.realpathSync.native(current); } catch { woFail('watchout_unavailable'); }
    if (!woSamePath(resolved, woPath.join(realRoot, ...walked))) woFail('watchout_path_forbidden');
  }
  if (parts.length === 0) return root;
  if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) woFail('watchout_path_forbidden');
  return current;
}
function woEnsureDir(root, dirParts) {
  const realRoot = woVerifyRoot(root);
  let current = root;
  const walked = [];
  for (const part of dirParts) {
    woCheckSegment(part);
    walked.push(part);
    current = woPath.join(current, part);
    let stat;
    try { stat = woFs.lstatSync(current); }
    catch (error) {
      if (error.code !== 'ENOENT') woFail('watchout_unavailable');
      try { woFs.mkdirSync(current, {mode: 0o700}); stat = woFs.lstatSync(current); }
      catch { woFail('watchout_write_failed'); }
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) woFail('watchout_path_forbidden');
    let resolved;
    try { resolved = woFs.realpathSync.native(current); } catch { woFail('watchout_unavailable'); }
    if (!woSamePath(resolved, woPath.join(realRoot, ...walked))) woFail('watchout_path_forbidden');
  }
  return current;
}
function woReadText(root, parts, limit) {
  const file = woEntry(root, parts, 'file');
  if (!file) return null;
  let fd;
  try {
    fd = woFs.openSync(file, 'r');
    const stat = woFs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) woFail('watchout_file_invalid');
    const bytes = woFs.readFileSync(fd);
    if (bytes.length > limit) woFail('watchout_file_invalid');
    return bytes.toString('utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (error instanceof WatchoutInputError) throw error;
    woFail('watchout_unavailable');
  } finally {
    if (fd !== undefined) woFs.closeSync(fd);
  }
}
function woReadJson(root, parts, limit, format) {
  const text = woReadText(root, parts, limit);
  if (text === null) return null;
  let value;
  try { value = JSON.parse(text); } catch { woFail('watchout_file_invalid'); }
  if (!woObject(value) || value.format !== format) woFail('watchout_file_invalid');
  return value;
}
function woWriteAtomic(root, parts, text) {
  if (!Array.isArray(parts) || parts.length === 0) woFail('watchout_path_forbidden');
  const name = parts.at(-1);
  woCheckSegment(name);
  const dir = woEnsureDir(root, parts.slice(0, -1));
  const target = woPath.join(dir, name);
  try {
    const existing = woFs.lstatSync(target);
    if (existing.isSymbolicLink() || !existing.isFile()) woFail('watchout_path_forbidden');
  } catch (error) {
    if (error instanceof WatchoutInputError) throw error;
    if (error.code !== 'ENOENT') woFail('watchout_write_failed');
  }
  const tmp = woPath.join(dir, `.${name}.${woCrypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    woFs.writeFileSync(tmp, text, {flag: 'wx', mode: 0o600});
    woFs.renameSync(tmp, target);
  } catch (error) {
    try { woFs.rmSync(tmp, {force: true}); } catch { /* ignore cleanup failure */ }
    if (error instanceof WatchoutInputError) throw error;
    woFail('watchout_write_failed');
  }
}
function woRemoveFile(root, parts) {
  const file = woEntry(root, parts, 'file');
  if (!file) return false;
  try { woFs.unlinkSync(file); return true; }
  catch { woFail('watchout_write_failed'); }
}
function woSaveBoundedJson(root, parts, doc, maxBytes) {
  let text = JSON.stringify(doc, null, 2) + '\n';
  while (Array.isArray(doc.history) && doc.history.length > 0 && Buffer.byteLength(text) > maxBytes) {
    doc.history.shift();
    text = JSON.stringify(doc, null, 2) + '\n';
  }
  if (Buffer.byteLength(text) > maxBytes) woFail('watchout_file_too_large');
  woWriteAtomic(root, parts, text);
}
const woClone = value => JSON.parse(JSON.stringify(value));

// ---------- data loaders & projections ----------
function woParseAnchorEntry(key, rawSpec) {
  if (!WATCHOUT_ANCHOR_RE.test(key)) woFail('watchout_outline_invalid');
  const reqExpr = val => {
    const parsed = woParseTimeExpr(val);
    if (!parsed) woFail('watchout_outline_invalid');
    return parsed;
  };
  if (typeof rawSpec === 'string') {
    const expr = reqExpr(rawSpec);
    return {kind: 'expr', expr};
  }
  if (!woObject(rawSpec)) woFail('watchout_outline_invalid');
  if (rawSpec.fallback !== undefined) {
    if (typeof rawSpec.fallback === 'string') return {kind: 'fallback_expr', expr: reqExpr(rawSpec.fallback)};
    if (woObject(rawSpec.fallback) && (rawSpec.fallback.weekday !== undefined || rawSpec.fallback.weekend !== undefined)) {
      return {
        kind: 'fallback_schedule',
        weekday: reqExpr(rawSpec.fallback.weekday ?? rawSpec.fallback.weekend),
        weekend: reqExpr(rawSpec.fallback.weekend ?? rawSpec.fallback.weekday),
      };
    }
    woFail('watchout_outline_invalid');
  }
  if (rawSpec.fixed !== undefined) return {kind: 'fixed_spec', expr: reqExpr(rawSpec.fixed)};
  if (rawSpec.weekday !== undefined || rawSpec.weekend !== undefined) {
    return {
      kind: 'schedule',
      weekday: reqExpr(rawSpec.weekday ?? rawSpec.weekend),
      weekend: reqExpr(rawSpec.weekend ?? rawSpec.weekday),
    };
  }
  if (rawSpec.time !== undefined || rawSpec.at !== undefined) {
    return {kind: 'fixed_spec', expr: reqExpr(rawSpec.time ?? rawSpec.at)};
  }
  if (key === 'W') {
    return {kind: 'fallback_schedule', weekday: reqExpr('08:00'), weekend: reqExpr('09:30')};
  }
  woFail('watchout_outline_invalid');
}

function woBuildDefaultAnchors() {
  const out = {};
  for (const [key, spec] of Object.entries(WATCHOUT_DEFAULT_ANCHOR_SPECS)) {
    out[key] = woParseAnchorEntry(key, spec);
  }
  return out;
}

function woResolveAnchors(outline, day, date) {
  const specs = {...woBuildDefaultAnchors(), ...(outline?.anchors ?? {})};
  const weekday = woWeekdayOf(date);
  const weekend = woIsWeekend(weekday);
  const resolved = {};
  const visiting = new Set();
  const evalExpr = parsed => {
    if (parsed.kind === 'fixed') return parsed.hhmm;
    const base = resolveOne(parsed.anchor);
    return woAddMinutesToTime(base.time, parsed.offset_minutes);
  };
  const resolveOne = key => {
    if (Object.hasOwn(resolved, key)) return resolved[key];
    if (!Object.hasOwn(specs, key) || visiting.has(key)) woFail('watchout_outline_invalid');
    visiting.add(key);
    let entry;
    if (key === 'W' && day?.wake_at && woValidTime(day.wake_at)) {
      entry = {time: day.wake_at, source: 'wake'};
    } else {
      const spec = specs[key];
      if (spec.kind === 'fallback_expr') entry = {time: evalExpr(spec.expr), source: 'fallback'};
      else if (spec.kind === 'fallback_schedule') entry = {time: evalExpr(weekend ? spec.weekend : spec.weekday), source: 'fallback'};
      else if (spec.kind === 'fixed_spec') entry = {time: evalExpr(spec.expr), source: 'fixed'};
      else if (spec.kind === 'schedule') entry = {time: evalExpr(weekend ? spec.weekend : spec.weekday), source: 'schedule'};
      else entry = {time: evalExpr(spec.expr), source: key === 'W' ? 'fallback' : (spec.expr.kind === 'fixed' ? 'fixed' : 'relative')};
    }
    visiting.delete(key);
    resolved[key] = entry;
    return entry;
  };
  for (const key of Object.keys(specs)) resolveOne(key);
  return resolved;
}

function woEvalTimeExpr(parsed, anchors) {
  if (!parsed) return null;
  if (parsed.kind === 'fixed') return parsed.hhmm;
  const base = anchors[parsed.anchor];
  if (!base) woFail('watchout_outline_invalid');
  return woAddMinutesToTime(base.time, parsed.offset_minutes);
}

function woParseSubItems(rawSub) {
  if (rawSub === undefined || rawSub === null) return [];
  if (!Array.isArray(rawSub) || rawSub.length > WATCHOUT_LIMITS.subItems) woFail('watchout_outline_invalid');
  return rawSub.map(el => {
    if (typeof el === 'string') return woCleanText(el, 1, 240, 'watchout_outline_invalid');
    if (woObject(el)) {
      const head = woCleanText(el.title ?? el.name ?? el.label, 1, 160, 'watchout_outline_invalid');
      const tail = woOptionalText(el.detail ?? el.notes ?? el.note ?? null, 160, 'watchout_outline_invalid');
      return tail ? `${head}（${tail}）` : head;
    }
    woFail('watchout_outline_invalid');
  });
}

function woParseProgressions(rawProgressions, rawLegacyQuad) {
  const merged = {};
  if (rawProgressions !== undefined && rawProgressions !== null) {
    if (!woObject(rawProgressions)) woFail('watchout_outline_invalid');
    Object.assign(merged, rawProgressions);
  }
  if (rawLegacyQuad !== undefined && rawLegacyQuad !== null && merged.quad === undefined) {
    if (Array.isArray(rawLegacyQuad)) merged.quad = {title: 'quad', stages: rawLegacyQuad};
    else if (woObject(rawLegacyQuad)) merged.quad = rawLegacyQuad;
    else woFail('watchout_outline_invalid');
  }
  const out = {};
  for (const [key, spec] of Object.entries(merged)) {
    if (!WATCHOUT_ID_RE.test(key) || !woObject(spec)) woFail('watchout_outline_invalid');
    const title = spec.title !== undefined ? woCleanText(spec.title, 1, 160, 'watchout_outline_invalid') : key;
    if (!Array.isArray(spec.stages) || spec.stages.length === 0 || spec.stages.length > WATCHOUT_LIMITS.stages) {
      woFail('watchout_outline_invalid');
    }
    const stages = spec.stages.map(st => {
      if (typeof st === 'string') return {name: woCleanText(st, 1, 240, 'watchout_outline_invalid'), detail: null};
      if (woObject(st)) {
        const directDetail = woOptionalText(st.detail ?? st.description ?? st.notes ?? st.prescription ?? null, 400, 'watchout_outline_invalid') ?? null;
        const listDetail = directDetail === null && Array.isArray(st.items)
          ? (woClip(woParseSubItems(st.items).join('；'), 400) || null)
          : null;
        return {
          name: woCleanText(st.name ?? st.title ?? st.label, 1, 160, 'watchout_outline_invalid'),
          detail: directDetail ?? listDetail,
        };
      }
      woFail('watchout_outline_invalid');
    });
    const rawDefault = spec.default_index ?? spec.initial_index ?? 0;
    if (!Number.isSafeInteger(rawDefault) || rawDefault < 0 || rawDefault >= stages.length) woFail('watchout_outline_invalid');
    out[key] = {
      key,
      title,
      stages,
      default_index: rawDefault,
      advance_when: woOptionalText(spec.advance_when ?? null, 300, 'watchout_outline_invalid') ?? null,
      regress_when: woOptionalText(spec.regress_when ?? null, 300, 'watchout_outline_invalid') ?? null,
    };
  }
  return out;
}

function woParseMetricRules(rawMetrics) {
  if (rawMetrics === undefined || rawMetrics === null) return {};
  const entries = Array.isArray(rawMetrics)
    ? rawMetrics.map(item => [woObject(item) ? item.metric : null, item])
    : (woObject(rawMetrics) ? Object.entries(rawMetrics) : null);
  if (!entries) woFail('watchout_outline_invalid');
  const out = {};
  for (const [key, spec] of entries) {
    if (typeof key !== 'string' || !WATCHOUT_ID_RE.test(key) || !woObject(spec)) woFail('watchout_outline_invalid');
    const above = spec.alert_above ?? spec.threshold ?? spec.warn_above ?? spec.max ?? null;
    if (above !== null && (typeof above !== 'number' || !Number.isFinite(above))) woFail('watchout_outline_invalid');
    const days = spec.consecutive_days ?? 3;
    if (!Number.isSafeInteger(days) || days < 2 || days > 7) woFail('watchout_outline_invalid');
    const rising = spec.rising ?? (spec.trend === 'rising');
    if (typeof rising !== 'boolean') woFail('watchout_outline_invalid');
    const enabled = spec.enabled ?? true;
    if (typeof enabled !== 'boolean') woFail('watchout_outline_invalid');
    const action = woOptionalText(spec.action ?? spec.advice ?? null, 240, 'watchout_outline_invalid') ?? null;
    out[key] = {
      title: spec.title !== undefined ? woCleanText(spec.title, 1, 120, 'watchout_outline_invalid') : key,
      alert_above: above,
      consecutive_days: days,
      rising,
      action,
      enabled,
    };
  }
  return out;
}

function woParseRedFlags(rawFlags) {
  if (rawFlags === undefined || rawFlags === null) return [];
  const list = Array.isArray(rawFlags) ? rawFlags : (woObject(rawFlags) && Array.isArray(rawFlags.items) ? rawFlags.items : null);
  if (!list || list.length > WATCHOUT_LIMITS.redFlags) woFail('watchout_outline_invalid');
  return list.map(item => {
    if (typeof item === 'string') return woCleanText(item, 1, 300, 'watchout_outline_invalid');
    if (woObject(item)) {
      const title = woCleanText(item.title ?? item.symptom ?? item.trigger ?? item.label, 1, 200, 'watchout_outline_invalid');
      const action = woOptionalText(item.action ?? item.advice ?? item.detail ?? null, 200, 'watchout_outline_invalid');
      return action ? `${title} → ${action}` : title;
    }
    woFail('watchout_outline_invalid');
  });
}

function woResolveTier(entry) {
  if (entry.tier !== undefined && entry.tier !== null) {
    if (!WATCHOUT_TIERS.includes(entry.tier)) woFail('watchout_outline_invalid');
    return entry.tier;
  }
  if (entry.max_level !== undefined && entry.max_level !== null) {
    if (!Object.hasOwn(WATCHOUT_MAX_LEVEL_TO_TIER, entry.max_level)) woFail('watchout_outline_invalid');
    return WATCHOUT_MAX_LEVEL_TO_TIER[entry.max_level];
  }
  return 'B';
}

function woNormalizeOutline(raw) {
  if (!woObject(raw)) woFail('watchout_file_invalid');
  const isLegacyFormat = raw.format === 'watchout-outline-v1';
  const isDailySchema = typeof raw.schema === 'string' && WATCHOUT_OUTLINE_SCHEMAS.includes(raw.schema);
  if (!isLegacyFormat && !isDailySchema) woFail('watchout_file_invalid');

  const anchors = {...woBuildDefaultAnchors()};
  if (raw.anchors !== undefined && raw.anchors !== null) {
    if (!woObject(raw.anchors)) woFail('watchout_outline_invalid');
    for (const [key, spec] of Object.entries(raw.anchors)) {
      anchors[key] = woParseAnchorEntry(key, spec);
    }
  }
  const progressions = woParseProgressions(raw.progressions, raw.quad_progression);
  const metricRules = woParseMetricRules(raw.metrics ?? raw.metric_rules ?? raw.alert_rules ?? (woObject(raw.main_line) ? raw.main_line.alert_rules : null));
  const redFlags = woParseRedFlags(raw.red_flags ?? raw.red_flags_escalate_to_call);
  const mainLine = typeof raw.main_line === 'string'
    ? woCleanText(raw.main_line, 1, 500, 'watchout_outline_invalid')
    : (woObject(raw.main_line) ? woClone(raw.main_line) : null);
  const caps = woObject(raw.caps) ? woClone(raw.caps) : null;

  const rawNodes = raw.nodes ?? raw.items;
  if (!Array.isArray(rawNodes) || rawNodes.length > WATCHOUT_LIMITS.outlineItems) woFail('watchout_outline_invalid');
  const rawExtraRules = raw.rules ?? [];
  if (!Array.isArray(rawExtraRules) || rawNodes.length + rawExtraRules.length > WATCHOUT_LIMITS.outlineItems) {
    woFail('watchout_outline_invalid');
  }

  const seen = new Set();
  const items = [];
  const rules = [];
  const parseEntry = (entry, forceRule = false) => {
    if (!woObject(entry) || typeof entry.id !== 'string' || !WATCHOUT_ID_RE.test(entry.id) || seen.has(entry.id)) {
      woFail('watchout_outline_invalid');
    }
    seen.add(entry.id);
    const rawKind = forceRule ? (entry.kind ?? 'rule') : (entry.kind ?? null);
    if (rawKind !== null && (typeof rawKind !== 'string' || !WATCHOUT_ID_RE.test(rawKind)
      || (isLegacyFormat && !WATCHOUT_SCHEDULED_KINDS.includes(rawKind) && !WATCHOUT_RULE_KINDS.includes(rawKind)))) {
      woFail('watchout_outline_invalid');
    }
    const isRule = forceRule || (rawKind !== null && !WATCHOUT_SCHEDULED_KINDS.includes(rawKind));
    const titleSource = entry.title ?? entry.label ?? entry.name ?? (isRule ? entry.trigger : undefined);
    const title = woCleanText(titleSource, 1, 160, 'watchout_outline_invalid');
    const tier = woResolveTier(entry);
    const maxLevel = typeof entry.max_level === 'string' ? entry.max_level : null;
    const explicitDays = woNormalizeDays(entry.days);
    const enabled = entry.enabled ?? true;
    if (typeof enabled !== 'boolean') woFail('watchout_outline_invalid');
    const critical = entry.critical ?? false;
    if (typeof critical !== 'boolean') woFail('watchout_outline_invalid');
    const rawNotes = entry.notes ?? entry.note ?? entry.detail ?? (isRule ? entry.advice : undefined);
    const maxNotesLen = isLegacyFormat ? 300 : 1000;
    const notes = rawNotes === undefined || rawNotes === null ? null : woCleanText(rawNotes, 0, maxNotesLen, 'watchout_outline_invalid');
    const subItems = woParseSubItems(entry.sub_items ?? entry.items ?? entry.checklist ?? entry.steps);

    if (isRule) {
      let intervalMinutes = Number.isSafeInteger(entry.interval_minutes) && entry.interval_minutes > 0 ? entry.interval_minutes : null;
      if (intervalMinutes === null && typeof entry.every === 'string') {
        const em = entry.every.trim().match(new RegExp('^(?:(\\d+)h)?(?:(\\d+)m)?' + WATCHOUT_END));
        if (em && (em[1] || em[2])) intervalMinutes = Number(em[1] ?? 0) * 60 + Number(em[2] ?? 0);
      }
      rules.push({
        id: entry.id,
        kind: rawKind ?? 'rule',
        title,
        tier,
        max_level: maxLevel,
        days: explicitDays,
        trigger: woOptionalText(entry.trigger ?? null, 160, 'watchout_outline_invalid') ?? null,
        advice: woOptionalText(entry.advice ?? null, 300, 'watchout_outline_invalid') ?? null,
        interval_minutes: intervalMinutes,
        notes: notes || null,
        sub_items: subItems,
        enabled,
      });
      return;
    }

    let winStart = null, winEnd = null;
    if (entry.window !== undefined && entry.window !== null) {
      if (Array.isArray(entry.window) && entry.window.length === 2) {
        [winStart, winEnd] = entry.window;
      } else if (woObject(entry.window) && (entry.window.start !== undefined || entry.window.end !== undefined)) {
        winStart = entry.window.start ?? null;
        winEnd = entry.window.end ?? null;
      } else {
        woFail('watchout_outline_invalid');
      }
    }
    const rawTimeInput = entry.time ?? entry.at ?? winStart ?? null;
    const rawWindowEndInput = entry.window_end ?? winEnd ?? null;
    const {inlineDays: startDays, parsedTime} = woSplitDayAndTimeExpr(rawTimeInput);
    const {inlineDays: endDays, parsedTime: parsedWindowEnd} = woSplitDayAndTimeExpr(rawWindowEndInput);
    if (parsedTime?.kind === 'relative' && !Object.hasOwn(anchors, parsedTime.anchor)) woFail('watchout_outline_invalid');
    if (parsedWindowEnd?.kind === 'relative' && !Object.hasOwn(anchors, parsedWindowEnd.anchor)) woFail('watchout_outline_invalid');

    let days = explicitDays;
    for (const extra of [startDays, endDays]) {
      if (extra) days = days ? [...new Set([...days, ...extra])] : extra;
    }

    const category = entry.category ?? 'other';
    if (isLegacyFormat ? !WATCHOUT_CATEGORIES.includes(category) : (typeof category !== 'string' || !WATCHOUT_ID_RE.test(category))) {
      woFail('watchout_outline_invalid');
    }
    const absenceCheck = entry.absence_check ?? null;
    if (absenceCheck !== null && (isLegacyFormat
      ? !WATCHOUT_ABSENCE_CHECKS.includes(absenceCheck)
      : (typeof absenceCheck !== 'string' || !WATCHOUT_ID_RE.test(absenceCheck)))) {
      woFail('watchout_outline_invalid');
    }
    const rawProgKey = entry.progression_key ?? (typeof entry.progression === 'string' ? entry.progression : null) ?? null;
    if (rawProgKey !== null && (typeof rawProgKey !== 'string' || !WATCHOUT_ID_RE.test(rawProgKey))) {
      woFail('watchout_outline_invalid');
    }

    items.push({
      id: entry.id,
      kind: rawKind ?? 'checklist',
      title,
      tier,
      max_level: maxLevel,
      time: parsedTime?.kind === 'fixed' ? parsedTime.hhmm : null,
      window_end: parsedWindowEnd?.kind === 'fixed' ? parsedWindowEnd.hhmm : null,
      time_spec: parsedTime,
      window_end_spec: parsedWindowEnd,
      days,
      category,
      absence_check: absenceCheck,
      critical,
      notes: notes || null,
      sub_items: subItems,
      progression_key: rawProgKey,
      enabled,
    });
  };

  for (const entry of rawNodes) parseEntry(entry, false);
  for (const entry of rawExtraRules) parseEntry(entry, true);

  const outline = {
    loaded: true,
    schema: isDailySchema ? raw.schema : 'watchout-outline-v1',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    main_line: mainLine,
    caps,
    anchors,
    items,
    rules,
    progressions,
    metric_rules: metricRules,
    red_flags: redFlags,
  };

  // Validate weekday and weekend anchor cycles & default time windows fail-closed at load time.
  for (const probeDate of ['2026-12-14', '2026-12-12']) {
    const resolvedAnchors = woResolveAnchors(outline, {wake_at: null}, probeDate);
    for (const item of items) {
      const tStart = woEvalTimeExpr(item.time_spec, resolvedAnchors);
      const tEnd = woEvalTimeExpr(item.window_end_spec, resolvedAnchors);
      if (tStart !== null && tEnd !== null && woLogicalMinutes(tEnd) < woLogicalMinutes(tStart)) {
        woFail('watchout_outline_invalid');
      }
    }
  }
  return outline;
}

function woLoadOutline(root) {
  const text = woReadText(root, ['outline.json'], WATCHOUT_LIMITS.outlineBytes);
  if (text === null) {
    return {
      loaded: false,
      schema: null,
      updated_at: null,
      main_line: null,
      caps: null,
      anchors: {},
      items: [],
      rules: [],
      progressions: {},
      metric_rules: {},
      red_flags: [],
    };
  }
  let raw;
  try { raw = JSON.parse(text); } catch { woFail('watchout_file_invalid'); }
  return woNormalizeOutline(raw);
}

function woLoadRawOutlineForEdit(root, nowIso) {
  const text = woReadText(root, ['outline.json'], WATCHOUT_LIMITS.outlineBytes);
  if (text === null) {
    return {
      existed: false,
      previousRaw: null,
      raw: {
        schema: 'watchout.daily_outline.v1',
        updated_at: nowIso,
        anchors: {
          W: {fallback: {weekday: '08:00', weekend: '09:30'}},
          N: {weekday: '12:00', weekend: 'W+4h'},
          B: {fixed: '23:30'},
        },
        nodes: [],
      },
    };
  }
  let raw;
  try { raw = JSON.parse(text); } catch { woFail('watchout_file_invalid'); }
  if (!woObject(raw)) woFail('watchout_file_invalid');
  const isLegacyFormat = raw.format === 'watchout-outline-v1';
  const isDailySchema = typeof raw.schema === 'string' && WATCHOUT_OUTLINE_SCHEMAS.includes(raw.schema);
  if (!isLegacyFormat && !isDailySchema) woFail('watchout_file_invalid');
  return {existed: true, previousRaw: woClone(raw), raw};
}

function woLoadOutlineHistory(root) {
  const raw = woReadJson(root, ['outline_history.json'], WATCHOUT_LIMITS.outlineHistoryBytes, 'watchout-outline-history-v1');
  if (!raw) return {format: 'watchout-outline-history-v1', updated_at: null, history: []};
  const history = Array.isArray(raw.history)
    ? raw.history.filter(h => woObject(h) && (h.outline === null || woObject(h.outline))).slice(-WATCHOUT_LIMITS.outlineHistory)
    : [];
  return {format: 'watchout-outline-history-v1', updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null, history};
}

function woSaveOutlineHistory(root, doc) {
  woSaveBoundedJson(root, ['outline_history.json'], {
    format: 'watchout-outline-history-v1',
    updated_at: doc.updated_at,
    history: doc.history.slice(-WATCHOUT_LIMITS.outlineHistory),
  }, WATCHOUT_LIMITS.outlineHistoryBytes);
}

function woPushOutlineHistory(root, previousRaw, summary, nowIso) {
  const doc = woLoadOutlineHistory(root);
  doc.history.push({outline: previousRaw === null ? null : woClone(previousRaw), summary, at: nowIso});
  if (doc.history.length > WATCHOUT_LIMITS.outlineHistory) {
    doc.history.splice(0, doc.history.length - WATCHOUT_LIMITS.outlineHistory);
  }
  doc.updated_at = nowIso;
  woSaveOutlineHistory(root, doc);
}

// ---------- expiring schedule overrides ----------
function woFilterActiveOverrides(items, date) {
  const weekday = woWeekdayOf(date);
  return (Array.isArray(items) ? items : []).filter(ov => ov.enabled
    && date >= ov.start_date
    && date <= ov.end_date
    && woMatchesWeekday(ov.days, weekday));
}

function woProjectOverride(ov) {
  return {
    id: ov.id,
    title: ov.title,
    start_date: ov.start_date,
    end_date: ov.end_date,
    days: ov.days ? [...ov.days] : null,
    blocked_window: ov.blocked_window ? {...ov.blocked_window} : null,
    suppress_item_ids: [...(ov.suppress_item_ids ?? [])],
    inject_items: (ov.inject_items ?? []).map(item => ({
      ...item,
      sub_items: [...(item.sub_items ?? [])],
    })),
    enabled: ov.enabled,
    created_at: ov.created_at ?? null,
    updated_at: ov.updated_at ?? null,
  };
}

function woNormalizeBlockedWindow(rawWin, errorCode = 'invalid_watchout_override') {
  if (rawWin === undefined || rawWin === null) return null;
  if (!woObject(rawWin)) woFail(errorCode);
  const allowed = ['start', 'end', 'shift_to'];
  if (Object.keys(rawWin).some(k => !allowed.includes(k))) woFail(errorCode);
  if (!woValidTime(rawWin.start) || !woValidTime(rawWin.end)) woFail(errorCode);
  if (woLogicalMinutes(rawWin.end) <= woLogicalMinutes(rawWin.start)) woFail(errorCode);
  let shiftTo = null;
  if (rawWin.shift_to !== undefined && rawWin.shift_to !== null && rawWin.shift_to !== '') {
    if (!woValidTime(rawWin.shift_to)) woFail(errorCode);
    shiftTo = rawWin.shift_to;
  }
  return {start: rawWin.start, end: rawWin.end, shift_to: shiftTo};
}

function woNormalizeSuppressIds(rawIds, errorCode = 'invalid_watchout_override') {
  if (rawIds === undefined || rawIds === null) return [];
  if (!Array.isArray(rawIds) || rawIds.length > WATCHOUT_LIMITS.overrideSuppressIds) woFail(errorCode);
  const out = [];
  for (const id of rawIds) {
    if (typeof id !== 'string' || !WATCHOUT_ID_RE.test(id)) woFail(errorCode);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

function woNormalizeInjectItem(rawItem, errorCode = 'invalid_watchout_override') {
  if (!woObject(rawItem)) woFail(errorCode);
  const allowed = ['id', 'title', 'time', 'window_end', 'tier', 'category', 'sub_items', 'notes'];
  if (Object.keys(rawItem).some(k => !allowed.includes(k))) woFail(errorCode);
  let id;
  if (rawItem.id !== undefined && rawItem.id !== null && rawItem.id !== '') {
    if (typeof rawItem.id !== 'string' || !WATCHOUT_ID_RE.test(rawItem.id)) woFail(errorCode);
    id = rawItem.id;
  } else {
    id = 'oi_' + woCrypto.randomBytes(5).toString('hex');
  }
  const title = woCleanText(rawItem.title, 1, 160, errorCode);
  let time = null;
  if (rawItem.time !== undefined && rawItem.time !== null && rawItem.time !== '') {
    const parsedTime = woParseTimeExpr(rawItem.time);
    if (!parsedTime || (parsedTime.kind === 'relative' && !WATCHOUT_ANCHOR_RE.test(parsedTime.anchor))) woFail(errorCode);
    time = parsedTime.expr;
  }
  let windowEnd = null;
  if (rawItem.window_end !== undefined && rawItem.window_end !== null && rawItem.window_end !== '') {
    const parsedEnd = woParseTimeExpr(rawItem.window_end);
    if (!parsedEnd || (parsedEnd.kind === 'relative' && !WATCHOUT_ANCHOR_RE.test(parsedEnd.anchor))) woFail(errorCode);
    windowEnd = parsedEnd.expr;
  }
  const tier = rawItem.tier !== undefined && rawItem.tier !== null && rawItem.tier !== '' ? rawItem.tier : 'B';
  if (!WATCHOUT_TIERS.includes(tier)) woFail(errorCode);
  let category = 'other';
  if (rawItem.category !== undefined && rawItem.category !== null && rawItem.category !== '') {
    if (typeof rawItem.category !== 'string' || !WATCHOUT_ID_RE.test(rawItem.category)) woFail(errorCode);
    category = rawItem.category;
  }
  let subItems = [];
  if (rawItem.sub_items !== undefined && rawItem.sub_items !== null) {
    try { subItems = woParseSubItems(rawItem.sub_items); } catch { woFail(errorCode); }
  }
  const notes = rawItem.notes === undefined || rawItem.notes === null || rawItem.notes === ''
    ? null
    : woCleanText(rawItem.notes, 0, 400, errorCode) || null;
  return {id, title, time, window_end: windowEnd, tier, category, sub_items: subItems, notes};
}

function woNormalizeInjectItems(rawList, errorCode = 'invalid_watchout_override') {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList) || rawList.length > WATCHOUT_LIMITS.overrideInjectItems) woFail(errorCode);
  return rawList.map(item => woNormalizeInjectItem(item, errorCode));
}

function woLoadOverrides(root) {
  const raw = woReadJson(root, ['overrides.json'], WATCHOUT_LIMITS.overridesBytes, 'watchout-overrides-v1');
  if (!raw) return {format: 'watchout-overrides-v1', updated_at: null, items: [], history: []};
  const items = Array.isArray(raw.items) ? raw.items.filter(ov => woObject(ov)
    && typeof ov.id === 'string' && WATCHOUT_OVERRIDE_ID_RE.test(ov.id)
    && typeof ov.title === 'string' && ov.title.trim()
    && watchoutValidDate(ov.start_date) && watchoutValidDate(ov.end_date)
    && ov.end_date >= ov.start_date).map(ov => {
    let loadedDays = null;
    if (Array.isArray(ov.days) && ov.days.length > 0 && ov.days.length <= 14) {
      try { loadedDays = woNormalizeDays(ov.days); } catch { loadedDays = null; }
    }
    let blockedWindow = null;
    if (woObject(ov.blocked_window)) {
      try { blockedWindow = woNormalizeBlockedWindow(ov.blocked_window); } catch { blockedWindow = null; }
    }
    let suppressIds = [];
    if (Array.isArray(ov.suppress_item_ids)) {
      try { suppressIds = woNormalizeSuppressIds(ov.suppress_item_ids); } catch { suppressIds = []; }
    }
    const injectItems = [];
    if (Array.isArray(ov.inject_items)) {
      for (const inj of ov.inject_items.slice(0, WATCHOUT_LIMITS.overrideInjectItems)) {
        try { injectItems.push(woNormalizeInjectItem(inj)); } catch { /* skip corrupt inject item */ }
      }
    }
    return {
      id: ov.id,
      title: ov.title,
      start_date: ov.start_date,
      end_date: ov.end_date,
      days: loadedDays,
      blocked_window: blockedWindow,
      suppress_item_ids: suppressIds,
      inject_items: injectItems,
      enabled: typeof ov.enabled === 'boolean' ? ov.enabled : true,
      created_at: typeof ov.created_at === 'string' ? ov.created_at : null,
      updated_at: typeof ov.updated_at === 'string' ? ov.updated_at : null,
    };
  }) : [];
  const history = Array.isArray(raw.history)
    ? raw.history.filter(h => woObject(h) && Array.isArray(h.items)).slice(-WATCHOUT_LIMITS.overridesHistory)
    : [];
  return {
    format: 'watchout-overrides-v1',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    items,
    history,
  };
}

function woSaveOverrides(root, doc) {
  woSaveBoundedJson(root, ['overrides.json'], {
    format: 'watchout-overrides-v1',
    updated_at: doc.updated_at,
    items: doc.items,
    history: doc.history.slice(-WATCHOUT_LIMITS.overridesHistory),
  }, WATCHOUT_LIMITS.overridesBytes);
}

function woPushOverridesHistory(doc, summary, nowIso) {
  doc.history.push({items: woClone(doc.items), summary, at: nowIso});
  if (doc.history.length > WATCHOUT_LIMITS.overridesHistory) {
    doc.history.splice(0, doc.history.length - WATCHOUT_LIMITS.overridesHistory);
  }
}

function woLoadState(root) {
  const raw = woReadJson(root, ['state.json'], WATCHOUT_LIMITS.stateBytes, 'watchout-state-v1');
  if (!raw) return {format: 'watchout-state-v1', updated_at: null, stages: {}, history: []};
  const stages = {};
  if (woObject(raw.stages)) {
    for (const [key, st] of Object.entries(raw.stages)) {
      if (!WATCHOUT_ID_RE.test(key) || !woObject(st) || !Number.isSafeInteger(st.index) || st.index < 0) continue;
      stages[key] = {
        index: st.index,
        updated_at: typeof st.updated_at === 'string' ? st.updated_at : null,
        note: typeof st.note === 'string' ? st.note : null,
      };
    }
  }
  const history = Array.isArray(raw.history)
    ? raw.history.filter(h => woObject(h) && woObject(h.stages)).slice(-WATCHOUT_LIMITS.stateHistory)
    : [];
  return {
    format: 'watchout-state-v1',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    stages,
    history,
  };
}
function woSaveState(root, state) {
  const doc = {
    format: 'watchout-state-v1',
    updated_at: state.updated_at,
    stages: state.stages,
    history: state.history.slice(-WATCHOUT_LIMITS.stateHistory),
  };
  woWriteAtomic(root, ['state.json'], JSON.stringify(doc, null, 2) + '\n');
}
function woPushStateHistory(state, summary, nowIso) {
  state.history.push({
    stages: woClone(state.stages),
    summary,
    at: nowIso,
  });
  if (state.history.length > WATCHOUT_LIMITS.stateHistory) {
    state.history.splice(0, state.history.length - WATCHOUT_LIMITS.stateHistory);
  }
}
function woProjectProgression(key, prog, state) {
  const saved = state?.stages?.[key] ?? null;
  const rawIndex = saved ? saved.index : prog.default_index;
  const idx = Math.max(0, Math.min(prog.stages.length - 1, rawIndex));
  const stage = prog.stages[idx];
  return {
    key,
    title: prog.title,
    stage_index: idx,
    total_stages: prog.stages.length,
    stage_name: stage.name,
    stage_detail: stage.detail,
    advance_when: prog.advance_when,
    regress_when: prog.regress_when,
    updated_at: saved?.updated_at ?? null,
    note: saved?.note ?? null,
  };
}
function woProjectProgressions(outline, state) {
  const out = {};
  for (const [key, prog] of Object.entries(outline.progressions ?? {})) {
    out[key] = woProjectProgression(key, prog, state);
  }
  return out;
}

const woDefaultMode = () => ({current: 'normal', updated_at: null, until: null, note: null});
function woNormalizeMode(raw) {
  if (!woObject(raw) || !WATCHOUT_MODES.includes(raw.current)) return woDefaultMode();
  return {
    current: raw.current,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    until: typeof raw.until === 'string' && Number.isFinite(Date.parse(raw.until)) ? raw.until : null,
    note: typeof raw.note === 'string' ? raw.note : null,
  };
}
function woProjectMode(mode, nowMs) {
  if (mode.current !== 'normal' && mode.until !== null && Date.parse(mode.until) <= nowMs) {
    return {current: 'normal', updated_at: mode.updated_at, until: null, note: null};
  }
  return {...mode};
}
function woNormalizeDayMetrics(rawMetrics) {
  const out = {};
  if (!woObject(rawMetrics)) return out;
  for (const [key, entry] of Object.entries(rawMetrics)) {
    if (!WATCHOUT_ID_RE.test(key) || !woObject(entry) || typeof entry.value !== 'number' || !Number.isFinite(entry.value)) {
      continue;
    }
    out[key] = {
      value: woRoundMetric(entry.value),
      updated_at: typeof entry.updated_at === 'string' ? entry.updated_at : null,
      note: typeof entry.note === 'string' ? entry.note : null,
    };
    if (Object.keys(out).length >= WATCHOUT_LIMITS.dayMetrics) break;
  }
  return out;
}

function woLoadDay(root, date) {
  const raw = woReadJson(root, ['days', date + '.json'], WATCHOUT_LIMITS.dayBytes, 'watchout-day-v1');
  if (!raw) {
    return {
      format: 'watchout-day-v1',
      date,
      wake_at: null,
      wake_note: null,
      mode: woDefaultMode(),
      outline_status: {},
      metrics: {},
      items: [],
      history: [],
    };
  }
  if (raw.date !== undefined && raw.date !== date) woFail('watchout_file_invalid');
  const wakeAt = woValidTime(raw.wake_at) ? raw.wake_at : null;
  const wakeNote = typeof raw.wake_note === 'string' ? raw.wake_note : null;
  const outlineStatus = {};
  if (woObject(raw.outline_status)) {
    for (const [id, st] of Object.entries(raw.outline_status)) {
      if (!WATCHOUT_ID_RE.test(id) || !woObject(st) || !['pending', 'done', 'snoozed', 'skipped'].includes(st.status)) continue;
      outlineStatus[id] = {
        status: st.status,
        updated_at: typeof st.updated_at === 'string' ? st.updated_at : null,
        snooze_until: typeof st.snooze_until === 'string' && Number.isFinite(Date.parse(st.snooze_until)) ? st.snooze_until : null,
        note: typeof st.note === 'string' ? st.note : null,
      };
    }
  }
  const metrics = woNormalizeDayMetrics(raw.metrics);
  const items = Array.isArray(raw.items) ? raw.items.filter(item => woObject(item)
    && typeof item.id === 'string' && WATCHOUT_ID_RE.test(item.id)
    && typeof item.title === 'string' && item.title.trim()
    && WATCHOUT_ITEM_KINDS.includes(item.kind)
    && WATCHOUT_TIERS.includes(item.tier)
    && ['pending', 'done', 'snoozed', 'dropped'].includes(item.status)).map(item => ({
    id: item.id,
    title: item.title,
    kind: item.kind,
    tier: item.tier,
    status: item.status,
    trigger_event: typeof item.trigger_event === 'string' ? item.trigger_event : null,
    due_at: typeof item.due_at === 'string' && Number.isFinite(Date.parse(item.due_at)) ? item.due_at : null,
    snooze_until: typeof item.snooze_until === 'string' && Number.isFinite(Date.parse(item.snooze_until)) ? item.snooze_until : null,
    note: typeof item.note === 'string' ? item.note : null,
    created_at: typeof item.created_at === 'string' ? item.created_at : null,
    updated_at: typeof item.updated_at === 'string' ? item.updated_at : null,
  })) : [];
  const history = Array.isArray(raw.history) ? raw.history.filter(h => woObject(h) && woObject(h.outline_status) && Array.isArray(h.items) && woObject(h.mode))
    .slice(-WATCHOUT_LIMITS.dayHistory) : [];
  return {
    format: 'watchout-day-v1',
    date,
    wake_at: wakeAt,
    wake_note: wakeNote,
    mode: woNormalizeMode(raw.mode),
    outline_status: outlineStatus,
    metrics,
    items,
    history,
  };
}
function woSaveDay(root, day) {
  const doc = {
    format: 'watchout-day-v1',
    date: day.date,
    wake_at: day.wake_at ?? null,
    wake_note: day.wake_note ?? null,
    mode: day.mode,
    outline_status: day.outline_status,
    metrics: day.metrics ?? {},
    items: day.items,
    history: day.history.slice(-WATCHOUT_LIMITS.dayHistory),
  };
  woWriteAtomic(root, ['days', day.date + '.json'], JSON.stringify(doc, null, 2) + '\n');
}
function woPushDayHistory(day, summary, nowIso, {stateUndo = false} = {}) {
  day.history.push({
    wake_at: day.wake_at ?? null,
    wake_note: day.wake_note ?? null,
    outline_status: woClone(day.outline_status),
    metrics: woClone(day.metrics ?? {}),
    items: woClone(day.items),
    mode: woClone(day.mode),
    ...(stateUndo ? {state_undo: true} : {}),
    summary,
    at: nowIso,
  });
  if (day.history.length > WATCHOUT_LIMITS.dayHistory) {
    day.history.splice(0, day.history.length - WATCHOUT_LIMITS.dayHistory);
  }
}

function woOutlineDueState(resolvedTime, resolvedWindowEnd, statusEntry, {date, today, nowMs}) {
  const rawStatus = statusEntry?.status ?? 'pending';
  if (rawStatus === 'done') return {status: 'done', due_state: 'done', snooze_until: null};
  if (rawStatus === 'skipped') return {status: 'skipped', due_state: 'skipped', snooze_until: null};
  if (rawStatus === 'snoozed') {
    const untilMs = statusEntry?.snooze_until ? Date.parse(statusEntry.snooze_until) : NaN;
    if (Number.isFinite(untilMs) && untilMs > nowMs) {
      return {status: 'snoozed', due_state: 'snoozed', snooze_until: statusEntry.snooze_until};
    }
    return {status: 'pending', due_state: 'due', snooze_until: null};
  }
  if (date > today) return {status: 'pending', due_state: 'upcoming', snooze_until: null};
  if (date < today) {
    return {status: 'pending', due_state: resolvedTime !== null || resolvedWindowEnd !== null ? 'overdue' : 'upcoming', snooze_until: null};
  }
  const nowMin = woLogicalMinutes(woLocal(nowMs).time);
  if (resolvedTime !== null) {
    const timeMin = woLogicalMinutes(resolvedTime);
    let endMin = resolvedWindowEnd !== null ? woLogicalMinutes(resolvedWindowEnd) : timeMin + 30;
    if (endMin < timeMin) endMin += 1440;
    if (nowMin < timeMin) return {status: 'pending', due_state: 'upcoming', snooze_until: null};
    if (nowMin <= endMin) return {status: 'pending', due_state: 'due', snooze_until: null};
    return {status: 'pending', due_state: 'overdue', snooze_until: null};
  }
  if (resolvedWindowEnd !== null) {
    const endMin = woLogicalMinutes(resolvedWindowEnd);
    return {status: 'pending', due_state: nowMin <= endMin ? 'due' : 'overdue', snooze_until: null};
  }
  return {status: 'pending', due_state: 'upcoming', snooze_until: null};
}

function woProjectOutline(outline, day, {date, today, nowMs, anchors = null, state = null, overrides = null}) {
  const weekday = woWeekdayOf(date);
  const resolvedAnchors = anchors ?? woResolveAnchors(outline, day, date);
  const activeOverrides = woFilterActiveOverrides(overrides, date);
  const suppressedIds = new Set();
  const blockedRules = [];
  for (const ov of activeOverrides) {
    for (const id of ov.suppress_item_ids ?? []) suppressedIds.add(id);
    if (ov.blocked_window) {
      blockedRules.push({
        override_id: ov.id,
        start_min: woLogicalMinutes(ov.blocked_window.start),
        end_min: woLogicalMinutes(ov.blocked_window.end),
        shift_to: ov.blocked_window.shift_to ?? null,
      });
    }
  }
  const projected = [];
  for (const item of outline.items) {
    if (!item.enabled || !woMatchesWeekday(item.days, weekday)) continue;
    if (suppressedIds.has(item.id)) continue;
    let resolvedTime = woEvalTimeExpr(item.time_spec, resolvedAnchors);
    let resolvedWindowEnd = woEvalTimeExpr(item.window_end_spec, resolvedAnchors);
    let shiftedFrom = null;
    let overrideId = null;
    let blockedOut = false;
    const isTraining = item.category === 'training' || item.category === 'exercise';
    if (isTraining && resolvedTime !== null && blockedRules.length > 0) {
      for (const rule of blockedRules) {
        const itemStart = woLogicalMinutes(resolvedTime);
        const itemEnd = resolvedWindowEnd !== null ? woLogicalMinutes(resolvedWindowEnd) : itemStart + 1;
        const effectiveEnd = itemEnd < itemStart ? itemEnd + 1440 : itemEnd;
        if (itemStart < rule.end_min && effectiveEnd > rule.start_min) {
          if (rule.shift_to) {
            const dur = resolvedWindowEnd !== null ? Math.max(0, effectiveEnd - itemStart) : 0;
            shiftedFrom = shiftedFrom ?? resolvedTime;
            overrideId = rule.override_id;
            resolvedTime = rule.shift_to;
            resolvedWindowEnd = dur > 0 ? woAddMinutesToTime(resolvedTime, dur) : null;
          } else {
            blockedOut = true;
            break;
          }
        }
      }
    }
    if (blockedOut) continue;
    const st = day.outline_status[item.id] ?? null;
    const calc = woOutlineDueState(resolvedTime, resolvedWindowEnd, st, {date, today, nowMs});
    const progKey = item.progression_key ?? null;
    const progSpec = progKey && outline.progressions && Object.hasOwn(outline.progressions, progKey)
      ? outline.progressions[progKey]
      : null;
    projected.push({
      id: item.id,
      kind: item.kind ?? 'checklist',
      title: item.title,
      tier: item.tier,
      max_level: item.max_level ?? null,
      time: resolvedTime,
      window_end: resolvedWindowEnd,
      time_expr: item.time_spec?.expr ?? null,
      window_end_expr: item.window_end_spec?.expr ?? null,
      days: item.days ?? null,
      category: item.category,
      absence_check: item.absence_check,
      critical: item.critical === true,
      notes: item.notes,
      sub_items: item.sub_items ?? [],
      progression_key: progKey,
      progression: progSpec ? woProjectProgression(progKey, progSpec, state) : null,
      status: calc.status,
      due_state: calc.due_state,
      snooze_until: calc.snooze_until,
      note: st?.note ?? null,
      updated_at: st?.updated_at ?? null,
      ...(shiftedFrom !== null ? {shifted_from: shiftedFrom, override_id: overrideId} : {}),
    });
  }
  const seenIds = new Set(projected.map(i => i.id));
  for (const ov of activeOverrides) {
    for (const inj of ov.inject_items ?? []) {
      if (seenIds.has(inj.id)) continue;
      seenIds.add(inj.id);
      const timeParsed = inj.time ? woParseTimeExpr(inj.time) : null;
      const endParsed = inj.window_end ? woParseTimeExpr(inj.window_end) : null;
      const resolvedTime = timeParsed && (timeParsed.kind !== 'relative' || Object.hasOwn(resolvedAnchors, timeParsed.anchor))
        ? woEvalTimeExpr(timeParsed, resolvedAnchors)
        : null;
      const resolvedWindowEnd = endParsed && (endParsed.kind !== 'relative' || Object.hasOwn(resolvedAnchors, endParsed.anchor))
        ? woEvalTimeExpr(endParsed, resolvedAnchors)
        : null;
      const st = day.outline_status[inj.id] ?? null;
      const calc = woOutlineDueState(resolvedTime, resolvedWindowEnd, st, {date, today, nowMs});
      projected.push({
        id: inj.id,
        kind: 'checklist',
        title: inj.title,
        tier: inj.tier ?? 'B',
        max_level: null,
        time: resolvedTime,
        window_end: resolvedWindowEnd,
        time_expr: inj.time ?? null,
        window_end_expr: inj.window_end ?? null,
        days: null,
        category: inj.category ?? 'other',
        absence_check: null,
        notes: inj.notes ?? null,
        sub_items: inj.sub_items ? [...inj.sub_items] : [],
        progression_key: null,
        progression: null,
        status: calc.status,
        due_state: calc.due_state,
        snooze_until: calc.snooze_until,
        note: st?.note ?? null,
        updated_at: st?.updated_at ?? null,
        injected: true,
        override_id: ov.id,
      });
    }
  }
  return projected;
}

function woProjectRules(outline, date) {
  const weekday = woWeekdayOf(date);
  return (outline.rules ?? []).filter(rule => rule.enabled && woMatchesWeekday(rule.days, weekday)).map(rule => ({...rule}));
}

function woComputeWeeklyMetrics(root, outline, targetDate, targetDay) {
  const dates = [];
  const days = [];
  const metricNames = [];
  for (let offset = -6; offset <= 0; offset++) {
    const d = woAddDays(targetDate, offset);
    dates.push(d);
    const dayDoc = offset === 0 ? targetDay : woLoadDay(root, d);
    days.push(dayDoc);
    for (const name of Object.keys(dayDoc.metrics ?? {})) {
      if (!metricNames.includes(name)) metricNames.push(name);
    }
  }
  const metrics = {};
  const alerts = [];
  for (const name of metricNames) {
    const daily = [];
    for (let i = 0; i < dates.length; i++) {
      const entry = days[i].metrics?.[name];
      if (entry) {
        daily.push({
          date: dates[i],
          value: entry.value,
          updated_at: entry.updated_at,
          note: entry.note,
        });
      }
    }
    if (!daily.length) continue;
    const sum = woRoundMetric(daily.reduce((acc, p) => acc + p.value, 0));
    const average = woRoundMetric(sum / daily.length);
    const values = daily.map(p => p.value);
    metrics[name] = {
      recorded_days: daily.length,
      sum,
      average,
      min: Math.min(...values),
      max: Math.max(...values),
      latest: daily.at(-1).value,
      daily,
    };

    const hasExplicitRules = Object.keys(outline?.metric_rules ?? {}).length > 0;
    const rule = outline?.metric_rules?.[name] ?? null;
    if (hasExplicitRules && !rule) continue;
    if (rule && !rule.enabled) continue;
    const threshold = rule ? rule.alert_above : 30;
    const needed = rule ? rule.consecutive_days : 3;
    const requireRising = rule ? rule.rising : false;
    if (threshold === null) continue;

    const endIdx = days[6].metrics?.[name] !== undefined ? 6 : 5;
    const streak = [];
    for (let i = endIdx; i >= 0; i--) {
      const entry = days[i].metrics?.[name];
      if (!entry || !(entry.value > threshold)) break;
      streak.unshift({date: dates[i], value: entry.value});
    }
    if (streak.length >= needed) {
      const tail = streak.slice(-needed);
      const isRising = tail.every((pt, idx) => idx === 0 || pt.value > tail[idx - 1].value);
      const isNonDecreasing = tail.every((pt, idx) => idx === 0 || pt.value >= tail[idx - 1].value);
      if (!requireRising || isRising) {
        const label = rule?.title ?? name;
        const actionText = rule?.action ?? null;
        alerts.push({
          metric: name,
          title: label,
          threshold,
          consecutive_days: streak.length,
          dates: streak.map(s => s.date),
          values: streak.map(s => s.value),
          trend: isRising ? 'rising' : (isNonDecreasing ? 'non_decreasing' : 'fluctuating'),
          rising: isRising,
          action: actionText,
          summary: `${label}连续${streak.length}天>${threshold}（${streak.map(s => s.value).join('→')}）` + (actionText ? `：${actionText}` : ''),
        });
      }
    }
  }
  return {
    window_start: dates[0],
    window_end: targetDate,
    dates,
    metrics,
    alerts,
  };
}

function woProjectItems(items, nowMs) {
  return items.map(item => {
    if (item.status === 'done') return {...item, due_state: 'done'};
    if (item.status === 'dropped') return {...item, due_state: 'dropped'};
    if (item.status === 'snoozed') {
      const untilMs = item.snooze_until ? Date.parse(item.snooze_until) : NaN;
      if (Number.isFinite(untilMs) && untilMs > nowMs) return {...item, due_state: 'snoozed'};
      return {...item, status: 'pending', snooze_until: null, due_state: 'due'};
    }
    if (item.due_at !== null) {
      const dueMs = Date.parse(item.due_at);
      const dueState = nowMs < dueMs ? 'upcoming' : (nowMs <= dueMs + 30 * 60000 ? 'due' : 'overdue');
      return {...item, due_state: dueState};
    }
    return {...item, due_state: 'pending'};
  });
}

function woLoadLessons(root) {
  const raw = woReadJson(root, ['lessons.json'], WATCHOUT_LIMITS.lessonsBytes, 'watchout-lessons-v1');
  if (!raw) return {format: 'watchout-lessons-v1', updated_at: null, items: [], history: []};
  const items = Array.isArray(raw.items) ? raw.items.filter(ls => woObject(ls)
    && typeof ls.id === 'string' && WATCHOUT_LESSON_ID_RE.test(ls.id)
    && typeof ls.trigger === 'string' && ls.trigger.trim()
    && typeof ls.advice === 'string' && ls.advice.trim()).map(ls => {
    let loadedTime = null;
    if (typeof ls.time === 'string' && ls.time.length <= 32 && !ls.time.includes('\0')) {
      const parsedTime = woParseTimeExpr(ls.time);
      if (parsedTime && (parsedTime.kind !== 'relative' || WATCHOUT_ANCHOR_RE.test(parsedTime.anchor))) {
        loadedTime = parsedTime.expr;
      }
    }
    let loadedDays = null;
    if (Array.isArray(ls.days) && ls.days.length > 0 && ls.days.length <= 14) {
      try { loadedDays = woNormalizeDays(ls.days); } catch { loadedDays = null; }
    }
    let loadedLinkedEvent = null;
    if (typeof ls.linked_event === 'string' && !ls.linked_event.includes('\0')) {
      const trimmed = ls.linked_event.replace(/\s+/g, ' ').trim();
      if (trimmed && [...trimmed].length <= 60) loadedLinkedEvent = trimmed;
    }
    let loadedLeadMinutes = null;
    if (Array.isArray(ls.lead_minutes) && ls.lead_minutes.length > 0 && ls.lead_minutes.length <= WATCHOUT_LIMITS.leadMinutes) {
      const valid = ls.lead_minutes.filter(m => Number.isSafeInteger(m) && m >= 1 && m <= 720);
      if (valid.length === ls.lead_minutes.length) {
        loadedLeadMinutes = [...new Set(valid)].sort((a, b) => b - a);
      }
    }
    return {
      id: ls.id,
      trigger: ls.trigger,
      advice: ls.advice,
      category: WATCHOUT_LESSON_CATEGORIES.includes(ls.category) ? ls.category : 'reminder',
      app_packages: Array.isArray(ls.app_packages) ? ls.app_packages.filter(p => typeof p === 'string' && WATCHOUT_PKG_RE.test(p)).slice(0, WATCHOUT_LIMITS.appPackages) : [],
      cooldown_minutes: Number.isSafeInteger(ls.cooldown_minutes) && ls.cooldown_minutes >= 0 && ls.cooldown_minutes <= 10080 ? ls.cooldown_minutes : 720,
      enabled: typeof ls.enabled === 'boolean' ? ls.enabled : true,
      time: loadedTime,
      days: loadedDays,
      linked_event: loadedLinkedEvent,
      lead_minutes: loadedLeadMinutes,
      created_at: typeof ls.created_at === 'string' ? ls.created_at : null,
      updated_at: typeof ls.updated_at === 'string' ? ls.updated_at : null,
    };
  }) : [];
  const history = Array.isArray(raw.history) ? raw.history.filter(h => woObject(h) && Array.isArray(h.items))
    .slice(-WATCHOUT_LIMITS.lessonsHistory) : [];
  return {
    format: 'watchout-lessons-v1',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    items,
    history,
  };
}
function woSaveLessons(root, doc) {
  const out = {
    format: 'watchout-lessons-v1',
    updated_at: doc.updated_at,
    items: doc.items,
    history: doc.history.slice(-WATCHOUT_LIMITS.lessonsHistory),
  };
  woWriteAtomic(root, ['lessons.json'], JSON.stringify(out, null, 2) + '\n');
}

function woLoadCallBrief(root) {
  const raw = woReadJson(root, ['call_brief.json'], WATCHOUT_LIMITS.callBriefBytes, 'watchout-call-brief-v1');
  if (!raw) return null;
  if (typeof raw.id !== 'string' || !WATCHOUT_TARGET_FRONTENDS.includes(raw.target_frontend)
    || typeof raw.purpose !== 'string' || !raw.purpose.trim()
    || typeof raw.expires_at !== 'string' || !Number.isFinite(Date.parse(raw.expires_at))) {
    woFail('watchout_file_invalid');
  }
  return {
    id: raw.id,
    target_frontend: raw.target_frontend,
    purpose: raw.purpose,
    checklist_ids: Array.isArray(raw.checklist_ids) ? raw.checklist_ids.filter(id => typeof id === 'string' && WATCHOUT_ID_RE.test(id)) : [],
    opening_hint: typeof raw.opening_hint === 'string' ? raw.opening_hint : null,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : null,
    expires_at: raw.expires_at,
    consumed_at: typeof raw.consumed_at === 'string' ? raw.consumed_at : null,
    consumed_by: typeof raw.consumed_by === 'string' ? raw.consumed_by : null,
  };
}
function woConsumeCallBrief(root, frontend, nowMs) {
  if (typeof frontend !== 'string' || !frontend) return null;
  const brief = woLoadCallBrief(root);
  if (!brief || brief.consumed_at !== null) return null;
  if (nowMs >= Date.parse(brief.expires_at)) return null;
  if (brief.target_frontend !== 'any' && brief.target_frontend !== frontend) return null;
  const consumed = {
    ...brief,
    consumed_at: woIsoLocal(nowMs),
    consumed_by: frontend,
  };
  woWriteAtomic(root, ['call_brief.json'], JSON.stringify({format: 'watchout-call-brief-v1', ...consumed}, null, 2) + '\n');
  return consumed;
}

function woValidatePackages(value) {
  if (!Array.isArray(value) || value.length > WATCHOUT_LIMITS.appPackages) woFail('invalid_watchout_app_packages');
  const out = [];
  for (const pkg of value) {
    if (typeof pkg !== 'string' || pkg.length > 128 || !WATCHOUT_PKG_RE.test(pkg)) woFail('invalid_watchout_app_package');
    if (!out.includes(pkg)) out.push(pkg);
  }
  return out;
}

function woMatchAliasPackages(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const lower = text.toLowerCase();
  const used = new Array(lower.length).fill(false);
  const out = [];
  for (const key of WATCHOUT_ALIAS_KEYS_BY_LEN) {
    const keyLower = key.toLowerCase();
    let pos = 0;
    while (pos <= lower.length - keyLower.length) {
      const idx = lower.indexOf(keyLower, pos);
      if (idx < 0) break;
      let overlaps = false;
      for (let i = idx; i < idx + keyLower.length; i++) {
        if (used[i]) { overlaps = true; break; }
      }
      if (!overlaps) {
        for (let i = idx; i < idx + keyLower.length; i++) used[i] = true;
        for (const pkg of WATCHOUT_APP_PACKAGE_ALIASES[key]) {
          if (!out.includes(pkg)) out.push(pkg);
        }
      }
      pos = idx + keyLower.length;
    }
  }
  return out;
}

function woResolveAppNames(rawNames) {
  if (!Array.isArray(rawNames) || rawNames.length > WATCHOUT_LIMITS.appPackages) woFail('invalid_watchout_app_names');
  const out = [];
  for (const raw of rawNames) {
    if (typeof raw !== 'string' || raw.includes('\0')) woFail('invalid_watchout_app_name');
    const trimmed = raw.trim();
    if (!trimmed || [...trimmed].length > 40) woFail('invalid_watchout_app_name');
    if (WATCHOUT_PKG_RE.test(trimmed)) {
      if (!out.includes(trimmed)) out.push(trimmed);
      continue;
    }
    for (const pkg of woMatchAliasPackages(trimmed)) {
      if (!out.includes(pkg)) out.push(pkg);
    }
  }
  return out.slice(0, WATCHOUT_LIMITS.appPackages);
}

function woMergePackages(...lists) {
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const pkg of list) {
      if (!out.includes(pkg)) {
        out.push(pkg);
        if (out.length >= WATCHOUT_LIMITS.appPackages) return out;
      }
    }
  }
  return out;
}

function woParseLessonTime(rawTime) {
  if (rawTime === undefined || rawTime === null || rawTime === '') return null;
  if (typeof rawTime !== 'string' || rawTime.length > 32 || rawTime.includes('\0')) {
    woFail('invalid_watchout_lesson_time');
  }
  const parsed = woParseTimeExpr(rawTime);
  if (!parsed || (parsed.kind === 'relative' && !WATCHOUT_ANCHOR_RE.test(parsed.anchor))) {
    woFail('invalid_watchout_lesson_time');
  }
  return parsed.expr;
}

function woParseLessonDays(rawDays) {
  if (rawDays === undefined || rawDays === null) return null;
  if (!Array.isArray(rawDays)) woFail('invalid_watchout_lesson_days');
  if (rawDays.length === 0) return null;
  if (rawDays.length > 14 || rawDays.some(item => typeof item !== 'string' || item.length > 16)) {
    woFail('invalid_watchout_lesson_days');
  }
  try {
    return woNormalizeDays(rawDays);
  } catch (error) {
    if (error instanceof WatchoutInputError && error.message === 'watchout_outline_invalid') {
      woFail('invalid_watchout_lesson_days');
    }
    throw error;
  }
}

function woResolveLessonTime(rawTime, anchors) {
  if (typeof rawTime !== 'string' || !rawTime) return null;
  const parsed = woParseTimeExpr(rawTime);
  if (!parsed) return null;
  if (parsed.kind === 'fixed') return parsed.hhmm;
  const base = anchors && Object.hasOwn(anchors, parsed.anchor) ? anchors[parsed.anchor] : null;
  return base ? woAddMinutesToTime(base.time, parsed.offset_minutes) : null;
}

function woParseLinkedEvent(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null;
  return woCleanText(rawValue, 1, 60, 'invalid_watchout_linked_event');
}

function woParseLeadMinutes(rawValue) {
  if (rawValue === undefined || rawValue === null) return null;
  if (!Array.isArray(rawValue)) woFail('invalid_watchout_lead_minutes');
  if (rawValue.length === 0) return null;
  if (rawValue.length > WATCHOUT_LIMITS.leadMinutes) woFail('invalid_watchout_lead_minutes');
  const out = [];
  for (const val of rawValue) {
    if (!Number.isSafeInteger(val) || val < 1 || val > 720) woFail('invalid_watchout_lead_minutes');
    if (!out.includes(val)) out.push(val);
  }
  return out.sort((a, b) => b - a);
}

function woFindLinkedEventMatch(keyword, projectedOutline, projectedItems) {
  const needle = keyword.toLowerCase();
  const candidates = [];
  for (const item of projectedOutline) {
    if (item.status === 'done' || item.status === 'skipped') continue;
    if (typeof item.title !== 'string' || !item.title.toLowerCase().includes(needle)) continue;
    if (!woValidTime(item.time)) continue;
    candidates.push({title: item.title, time: item.time, sort_min: woLogicalMinutes(item.time)});
  }
  for (const item of projectedItems) {
    if (item.status === 'done' || item.status === 'dropped') continue;
    if (typeof item.title !== 'string' || !item.title.toLowerCase().includes(needle)) continue;
    if (typeof item.due_at !== 'string') continue;
    const dueMs = Date.parse(item.due_at);
    if (!Number.isFinite(dueMs)) continue;
    const localTime = woLocal(dueMs).time;
    candidates.push({title: item.title, time: localTime, sort_min: woLogicalMinutes(localTime)});
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.sort_min - b.sort_min);
  return {title: candidates[0].title, time: candidates[0].time};
}

function woProjectActiveLessons(lessonsDoc, anchors, weekday, {projectedOutline = [], projectedItems = []} = {}) {
  return lessonsDoc.items
    .filter(ls => ls.enabled)
    .map(ls => {
      const base = {
        id: ls.id,
        trigger: ls.trigger,
        advice: ls.advice,
        category: WATCHOUT_LESSON_CATEGORIES.includes(ls.category) ? ls.category : 'reminder',
        app_packages: [...ls.app_packages],
        cooldown_minutes: ls.cooldown_minutes,
        time: ls.time ?? null,
        resolved_time: woResolveLessonTime(ls.time, anchors),
        days: ls.days ? [...ls.days] : null,
        applies_today: woMatchesWeekday(ls.days, weekday),
      };
      if (!ls.linked_event) return base;
      const effectiveLeads = Array.isArray(ls.lead_minutes) && ls.lead_minutes.length > 0
        ? [...ls.lead_minutes]
        : [...WATCHOUT_DEFAULT_LEAD_MINUTES];
      const match = base.applies_today ? woFindLinkedEventMatch(ls.linked_event, projectedOutline, projectedItems) : null;
      if (!match) {
        return {
          ...base,
          linked_event: ls.linked_event,
          lead_minutes: effectiveLeads,
          applies_today: false,
          lead_times: [],
          resolved_lead_times: [],
          matched_event_title: null,
          matched_event_time: null,
        };
      }
      const resolvedLeadTimes = effectiveLeads.map(m => ({
        lead_minutes: m,
        time: woAddMinutesToTime(match.time, -m),
      }));
      return {
        ...base,
        linked_event: ls.linked_event,
        lead_minutes: effectiveLeads,
        applies_today: true,
        lead_times: resolvedLeadTimes.map(x => x.time),
        resolved_lead_times: resolvedLeadTimes,
        matched_event_title: match.title,
        matched_event_time: match.time,
      };
    });
}

function woNormalizeWorkoutStepInput(rawStep) {
  if (!woObject(rawStep)) woFail('invalid_watchout_workout_step');
  const allowed = ['title', 'sets', 'reps', 'duration_seconds', 'cue'];
  if (Object.keys(rawStep).some(key => !allowed.includes(key))) woFail('invalid_watchout_workout_step');
  const title = woCleanText(rawStep.title, 1, 120, 'invalid_watchout_workout_step');
  let sets = 1;
  if (rawStep.sets !== undefined && rawStep.sets !== null) {
    if (!Number.isSafeInteger(rawStep.sets) || rawStep.sets < 1 || rawStep.sets > 10) woFail('invalid_watchout_workout_step');
    sets = rawStep.sets;
  }
  const reps = woOptionalText(rawStep.reps, 40, 'invalid_watchout_workout_step') ?? null;
  let durationSeconds = null;
  if (rawStep.duration_seconds !== undefined && rawStep.duration_seconds !== null) {
    if (!Number.isSafeInteger(rawStep.duration_seconds) || rawStep.duration_seconds < 5 || rawStep.duration_seconds > 1800) {
      woFail('invalid_watchout_workout_step');
    }
    durationSeconds = rawStep.duration_seconds;
  }
  const cue = woOptionalText(rawStep.cue, 200, 'invalid_watchout_workout_step') ?? null;
  return {title, sets, reps, duration_seconds: durationSeconds, cue};
}

function woLoadWorkout(root) {
  const raw = woReadJson(root, ['workout_session.json'], WATCHOUT_LIMITS.workoutBytes, 'watchout-workout-v1');
  if (!raw) return null;
  if (typeof raw.session_id !== 'string' || !WATCHOUT_ID_RE.test(raw.session_id)
    || !watchoutValidDate(raw.date)
    || !WATCHOUT_WORKOUT_STATUSES.includes(raw.status)
    || typeof raw.title !== 'string' || !raw.title.trim()
    || !Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > WATCHOUT_LIMITS.workoutSteps) {
    woFail('watchout_file_invalid');
  }
  const steps = raw.steps.map((st, idx) => {
    if (!woObject(st) || typeof st.title !== 'string' || !st.title.trim()
      || !Number.isSafeInteger(st.sets) || st.sets < 1 || st.sets > 10
      || !WATCHOUT_WORKOUT_STEP_STATUSES.includes(st.status)) {
      woFail('watchout_file_invalid');
    }
    const completedSets = Number.isSafeInteger(st.completed_sets) && st.completed_sets >= 0 && st.completed_sets <= st.sets
      ? st.completed_sets
      : 0;
    return {
      index: idx,
      title: st.title,
      sets: st.sets,
      reps: typeof st.reps === 'string' && st.reps ? st.reps : null,
      duration_seconds: Number.isSafeInteger(st.duration_seconds) && st.duration_seconds >= 5 && st.duration_seconds <= 1800
        ? st.duration_seconds
        : null,
      cue: typeof st.cue === 'string' && st.cue ? st.cue : null,
      completed_sets: completedSets,
      status: st.status,
      note: typeof st.note === 'string' && st.note ? st.note : null,
    };
  });
  const activeStepIdx = Number.isSafeInteger(raw.current_step_index)
    && raw.current_step_index >= 0 && raw.current_step_index < steps.length
    ? raw.current_step_index
    : null;
  const activeStep = activeStepIdx !== null ? steps[activeStepIdx] : null;
  const currentSet = raw.status === 'active' && activeStep
    ? (Number.isSafeInteger(raw.current_set) && raw.current_set >= 1 && raw.current_set <= activeStep.sets
      ? raw.current_set
      : Math.min(activeStep.sets, activeStep.completed_sets + 1))
    : null;
  const history = Array.isArray(raw.history)
    ? raw.history.filter(h => woObject(h) && WATCHOUT_WORKOUT_STATUSES.includes(h.status) && Array.isArray(h.steps))
      .slice(-WATCHOUT_LIMITS.workoutHistory)
    : [];
  return {
    format: 'watchout-workout-v1',
    session_id: raw.session_id,
    date: raw.date,
    status: raw.status,
    title: raw.title,
    focus_note: typeof raw.focus_note === 'string' && raw.focus_note ? raw.focus_note : null,
    outline_item_id: typeof raw.outline_item_id === 'string' && WATCHOUT_ID_RE.test(raw.outline_item_id) ? raw.outline_item_id : null,
    steps,
    current_step_index: raw.status === 'active' ? activeStepIdx : null,
    current_set: currentSet,
    started_at: typeof raw.started_at === 'string' ? raw.started_at : null,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    ended_at: typeof raw.ended_at === 'string' ? raw.ended_at : null,
    history,
  };
}

function woSaveWorkout(root, workout) {
  const doc = {
    format: 'watchout-workout-v1',
    session_id: workout.session_id,
    date: workout.date,
    status: workout.status,
    title: workout.title,
    focus_note: workout.focus_note ?? null,
    outline_item_id: workout.outline_item_id ?? null,
    steps: workout.steps.map((st, idx) => ({...st, index: idx})),
    current_step_index: workout.current_step_index ?? null,
    current_set: workout.current_set ?? null,
    started_at: workout.started_at ?? null,
    updated_at: workout.updated_at ?? null,
    ended_at: workout.ended_at ?? null,
    history: workout.history.slice(-WATCHOUT_LIMITS.workoutHistory),
  };
  woWriteAtomic(root, ['workout_session.json'], JSON.stringify(doc, null, 2) + '\n');
}

function woPushWorkoutHistory(workout, summary, nowIso) {
  workout.history.push({
    status: workout.status,
    focus_note: workout.focus_note ?? null,
    steps: woClone(workout.steps),
    current_step_index: workout.current_step_index,
    current_set: workout.current_set,
    ended_at: workout.ended_at ?? null,
    summary,
    at: nowIso,
  });
  if (workout.history.length > WATCHOUT_LIMITS.workoutHistory) {
    workout.history.splice(0, workout.history.length - WATCHOUT_LIMITS.workoutHistory);
  }
}

function woFormatStepSpec(step) {
  if (step.duration_seconds && step.reps) return `（${step.reps} / ${step.duration_seconds}秒）`;
  if (step.duration_seconds) return `（${step.duration_seconds}秒）`;
  if (step.reps) return `（${step.reps}）`;
  return '';
}

function woProjectWorkout(workout) {
  const totalSteps = workout.steps.length;
  const completedSteps = workout.steps.filter(s => s.status === 'done').length;
  const currentStep = workout.status === 'active' && workout.current_step_index !== null && workout.steps[workout.current_step_index]
    ? {...workout.steps[workout.current_step_index]}
    : null;
  const nextStepObj = currentStep
    ? (workout.steps.find((s, i) => i > workout.current_step_index && s.status === 'pending')
      ?? workout.steps.find(s => s.index !== workout.current_step_index && s.status === 'pending')
      ?? null)
    : null;
  const nextStep = nextStepObj ? {...nextStepObj} : null;

  let progressSummary;
  let nextPrompt;
  if (workout.status === 'active' && currentStep) {
    progressSummary = `第 ${currentStep.index + 1}/${totalSteps} 项「${currentStep.title}」第 ${workout.current_set}/${currentStep.sets} 组${woFormatStepSpec(currentStep)}`;
    const timingHint = currentStep.duration_seconds
      ? `（需计时 ${currentStep.duration_seconds} 秒，优先调用 call_timer）`
      : (currentStep.reps ? `（目标 ${currentStep.reps}）` : '');
    const cuePart = currentStep.cue ? `，要领：${currentStep.cue}` : '，完成后调用 workout_advance';
    const nextPart = nextStep ? `；下一项：${nextStep.title}` : '；此为最后一项';
    nextPrompt = `当前第 ${workout.current_set}/${currentStep.sets} 组${timingHint}${cuePart}${nextPart}`;
  } else if (workout.status === 'completed') {
    const allFinished = workout.steps.every(s => s.status === 'done' || s.status === 'skipped');
    progressSummary = allFinished ? `已完成全部 ${totalSteps} 项` : `已完成训练（${completedSteps}/${totalSteps} 项）`;
    nextPrompt = '整套训练已完成，可顺口询问痛感评分并用 log_metric 记录';
  } else {
    progressSummary = `已提前结束（完成 ${completedSteps}/${totalSteps} 项）`;
    nextPrompt = '本次训练已结束，如有需要可记录今日身体状态或指标';
  }

  return {
    session_id: workout.session_id,
    date: workout.date,
    status: workout.status,
    title: workout.title,
    focus_note: workout.focus_note,
    outline_item_id: workout.outline_item_id,
    total_steps: totalSteps,
    completed_steps: completedSteps,
    current_step_index: currentStep ? workout.current_step_index : null,
    current_set: currentStep ? workout.current_set : null,
    current_step: currentStep,
    next_step: nextStep,
    progress_summary: progressSummary,
    next_prompt: nextPrompt,
    started_at: workout.started_at,
    updated_at: workout.updated_at,
    ended_at: workout.ended_at,
    steps: workout.steps.map(s => ({...s})),
  };
}

function woMarkOutlineDoneIfLinked(root, outline, date, outlineItemId, nowIso) {
  if (!outlineItemId || !outline?.loaded) return false;
  const weekday = woWeekdayOf(date);
  const item = outline.items.find(i => i.id === outlineItemId && i.enabled && woMatchesWeekday(i.days, weekday));
  if (!item) return false;
  const day = woLoadDay(root, date);
  const prev = day.outline_status[item.id];
  woPushDayHistory(day, `done:${item.id}:${item.title}`, nowIso);
  day.outline_status[item.id] = {
    status: 'done',
    updated_at: nowIso,
    snooze_until: null,
    note: prev?.note ?? null,
  };
  woSaveDay(root, day);
  return true;
}

function woLoadPlan(root, includeContent) {
  const file = woEntry(root, ['plan.md'], 'file');
  if (!file) return {available: false, markdown: null};
  if (!includeContent) return {available: true, markdown: null};
  const raw = woReadText(root, ['plan.md'], WATCHOUT_LIMITS.planBytes);
  if (raw === null) return {available: false, markdown: null};
  return {
    available: true,
    markdown: woCapBlock(raw.replace(/\r\n/g, '\n').trim(), WATCHOUT_LIMITS.planChars),
  };
}

function woLoadPlanHistory(root) {
  const raw = woReadJson(root, ['plan_history.json'], WATCHOUT_LIMITS.planHistoryBytes, 'watchout-plan-history-v1');
  if (!raw) return {format: 'watchout-plan-history-v1', updated_at: null, history: []};
  const history = Array.isArray(raw.history)
    ? raw.history.filter(h => woObject(h) && (h.markdown === null || typeof h.markdown === 'string')).slice(-WATCHOUT_LIMITS.planHistory)
    : [];
  return {format: 'watchout-plan-history-v1', updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null, history};
}

function woSavePlanHistory(root, doc) {
  woSaveBoundedJson(root, ['plan_history.json'], {
    format: 'watchout-plan-history-v1',
    updated_at: doc.updated_at,
    history: doc.history.slice(-WATCHOUT_LIMITS.planHistory),
  }, WATCHOUT_LIMITS.planHistoryBytes);
}

function woPushPlanHistory(root, previousMarkdown, summary, nowIso) {
  const doc = woLoadPlanHistory(root);
  doc.history.push({markdown: previousMarkdown, summary, at: nowIso});
  if (doc.history.length > WATCHOUT_LIMITS.planHistory) {
    doc.history.splice(0, doc.history.length - WATCHOUT_LIMITS.planHistory);
  }
  doc.updated_at = nowIso;
  woSavePlanHistory(root, doc);
}

function woReplaceMarkdownSection(existing, headingQuery, newContent) {
  const text = String(existing ?? '').replace(/\r\n/g, '\n');
  const lines = text.length > 0 ? text.split('\n') : [];
  const queryClean = headingQuery.replace(/^#{1,6}\s*/, '').replace(/\s*#*$/, '').trim().toLowerCase();
  if (!queryClean) woFail('invalid_watchout_section_heading');
  const headingRe = /^(#{1,4})\s+(.+?)\s*#*$/;
  const headings = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = lines[i].match(headingRe);
    if (match) {
      headings.push({index: i, level: match[1].length, title: match[2].trim(), lower: match[2].trim().toLowerCase()});
    }
  }
  const target = headings.find(h => h.lower === queryClean) ?? headings.find(h => h.lower.includes(queryClean));
  if (!target) woFail('watchout_plan_section_not_found');
  let endIndex = lines.length;
  for (const h of headings) {
    if (h.index > target.index && h.level <= target.level) {
      endIndex = h.index;
      break;
    }
  }
  const body = newContent.replace(/\r\n/g, '\n').trimEnd();
  const startsWithHeading = headingRe.test(body.trimStart().split('\n')[0] ?? '');
  const replacementLines = startsWithHeading ? body.split('\n') : [lines[target.index], ...body.split('\n')];
  const before = lines.slice(0, target.index);
  const after = lines.slice(endIndex);
  const result = [
    ...before,
    ...replacementLines,
    ...(after.length > 0 && replacementLines.at(-1) !== '' ? [''] : []),
    ...after,
  ].join('\n').trimEnd() + '\n';
  return result;
}

// ---------- weight ledger ----------
function woLoadWeight(root) {
  const raw = woReadJson(root, ['weight.json'], WATCHOUT_LIMITS.weightBytes, 'watchout-weight-v1');
  if (!raw) return {format: 'watchout-weight-v1', updated_at: null, entries: [], history: []};
  const entries = Array.isArray(raw.entries) ? raw.entries.filter(e => woObject(e)
    && typeof e.id === 'string' && WATCHOUT_WEIGHT_ID_RE.test(e.id)
    && watchoutValidDate(e.date)
    && typeof e.weight_kg === 'number' && Number.isFinite(e.weight_kg)).map(e => ({
    id: e.id,
    date: e.date,
    recorded_at: typeof e.recorded_at === 'string' ? e.recorded_at : null,
    weight_kg: woRound2(e.weight_kg),
    timing: WATCHOUT_WEIGHT_TIMINGS.includes(e.timing) ? e.timing : 'morning',
    body_fat_pct: typeof e.body_fat_pct === 'number' && Number.isFinite(e.body_fat_pct) ? woRound1(e.body_fat_pct) : null,
    note: typeof e.note === 'string' && e.note ? e.note : null,
  })) : [];
  const history = Array.isArray(raw.history)
    ? raw.history.filter(h => woObject(h) && Array.isArray(h.entries)).slice(-WATCHOUT_LIMITS.weightHistory)
    : [];
  return {
    format: 'watchout-weight-v1',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    entries,
    history,
  };
}

function woSaveWeight(root, doc) {
  woSaveBoundedJson(root, ['weight.json'], {
    format: 'watchout-weight-v1',
    updated_at: doc.updated_at,
    entries: doc.entries,
    history: doc.history.slice(-WATCHOUT_LIMITS.weightHistory),
  }, WATCHOUT_LIMITS.weightBytes);
}

function woPushWeightHistory(doc, summary, nowIso) {
  doc.history.push({entries: woClone(doc.entries), summary, at: nowIso});
  if (doc.history.length > WATCHOUT_LIMITS.weightHistory) {
    doc.history.splice(0, doc.history.length - WATCHOUT_LIMITS.weightHistory);
  }
}

function woSortWeightEntries(entries) {
  return entries
    .map((entry, idx) => ({entry, idx}))
    .sort((a, b) => {
      if (a.entry.date !== b.entry.date) return a.entry.date < b.entry.date ? -1 : 1;
      const ra = a.entry.recorded_at ?? '';
      const rb = b.entry.recorded_at ?? '';
      if (ra !== rb) return ra < rb ? -1 : 1;
      return a.idx - b.idx;
    })
    .map(item => item.entry);
}

function woBuildDailyWeightSeries(sortedEntries, startDate, endDate) {
  const byDate = new Map();
  for (const e of sortedEntries) {
    if (e.date >= startDate && e.date <= endDate) byDate.set(e.date, e);
  }
  return [...byDate.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, e]) => ({
      date: e.date,
      weight_kg: e.weight_kg,
      timing: e.timing,
      body_fat_pct: e.body_fat_pct,
      note: e.note,
      id: e.id,
      recorded_at: e.recorded_at,
    }));
}

function woAverageWeight(series) {
  if (!series.length) return null;
  return woRound2(series.reduce((acc, item) => acc + item.weight_kg, 0) / series.length);
}

function woBuildWeightTrend(doc, targetDate, days = 30) {
  const sorted = woSortWeightEntries(doc.entries);
  const eligible = sorted.filter(e => e.date <= targetDate);
  const latestEntry = eligible.length > 0 ? {...eligible.at(-1)} : null;
  const previousEntry = eligible.length > 1 ? {...eligible.at(-2)} : null;
  const todayEligible = eligible.filter(e => e.date === targetDate);
  const todayEntry = todayEligible.length > 0 ? {...todayEligible.at(-1)} : null;
  const deltaVsPrevKg = latestEntry && previousEntry
    ? woRound2(latestEntry.weight_kg - previousEntry.weight_kg)
    : null;
  const windowStart = woAddDays(targetDate, -(days - 1));
  const windowEntries = eligible.filter(e => e.date >= windowStart).map(e => ({...e}));
  const dailySeries = woBuildDailyWeightSeries(eligible, windowStart, targetDate);
  const series7d = woBuildDailyWeightSeries(eligible, woAddDays(targetDate, -6), targetDate);
  const series30d = woBuildDailyWeightSeries(eligible, woAddDays(targetDate, -29), targetDate);
  const weights = windowEntries.map(e => e.weight_kg);
  return {
    today: targetDate,
    today_entry: todayEntry,
    latest_entry: latestEntry,
    previous_entry: previousEntry,
    delta_vs_prev_kg: deltaVsPrevKg,
    avg_7d_kg: woAverageWeight(series7d),
    avg_30d_kg: woAverageWeight(series30d),
    min_period_kg: weights.length ? Math.min(...weights) : null,
    max_period_kg: weights.length ? Math.max(...weights) : null,
    total_entries: doc.entries.length,
    daily_series: dailySeries,
    entries: windowEntries,
  };
}

function woBuildWeightSummary(doc, targetDate) {
  const trend = woBuildWeightTrend(doc, targetDate, 30);
  return {
    today_kg: trend.today_entry?.weight_kg ?? null,
    latest_kg: trend.latest_entry?.weight_kg ?? null,
    latest_date: trend.latest_entry?.date ?? null,
    delta_vs_prev_kg: trend.delta_vs_prev_kg,
    avg_7d_kg: trend.avg_7d_kg,
  };
}

// ---------- rehab PT course ledger ----------
function woLoadPtLedger(root) {
  const raw = woReadJson(root, ['pt_ledger.json'], WATCHOUT_LIMITS.ptBytes, 'watchout-pt-v1');
  if (!raw) {
    return {
      format: 'watchout-pt-v1',
      updated_at: null,
      configured: false,
      config: {...WATCHOUT_DEFAULT_PT_CONFIG},
      sessions: [],
      history: [],
    };
  }
  const rawCfg = woObject(raw.config) ? raw.config : {};
  const config = {
    package_name: typeof rawCfg.package_name === 'string' && rawCfg.package_name.trim() ? rawCfg.package_name.trim() : WATCHOUT_DEFAULT_PT_CONFIG.package_name,
    total_sessions: Number.isSafeInteger(rawCfg.total_sessions) && rawCfg.total_sessions >= 1 && rawCfg.total_sessions <= 200
      ? rawCfg.total_sessions
      : WATCHOUT_DEFAULT_PT_CONFIG.total_sessions,
    total_cost_cny: typeof rawCfg.total_cost_cny === 'number' && Number.isFinite(rawCfg.total_cost_cny) && rawCfg.total_cost_cny >= 0 && rawCfg.total_cost_cny <= 1000000
      ? woRound2(rawCfg.total_cost_cny)
      : WATCHOUT_DEFAULT_PT_CONFIG.total_cost_cny,
    cycle_note: typeof rawCfg.cycle_note === 'string' ? rawCfg.cycle_note : WATCHOUT_DEFAULT_PT_CONFIG.cycle_note,
  };
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.filter(s => woObject(s)
    && typeof s.id === 'string' && WATCHOUT_PT_ID_RE.test(s.id)
    && watchoutValidDate(s.date)
    && typeof s.coach_focus === 'string' && s.coach_focus.trim()).map((s, idx) => ({
    id: s.id,
    date: s.date,
    session_number: Number.isSafeInteger(s.session_number) && s.session_number >= 1 ? s.session_number : idx + 1,
    session_type: WATCHOUT_PT_TYPES.includes(s.session_type) ? s.session_type : 'rehab_correction',
    coach_focus: s.coach_focus,
    movements: typeof s.movements === 'string' && s.movements ? s.movements : null,
    feeling: typeof s.feeling === 'string' && s.feeling ? s.feeling : null,
    pain_score: typeof s.pain_score === 'number' && Number.isFinite(s.pain_score) && s.pain_score >= 0 && s.pain_score <= 10
      ? woRound1(s.pain_score)
      : null,
    homework: typeof s.homework === 'string' && s.homework ? s.homework : null,
    recorded_at: typeof s.recorded_at === 'string' ? s.recorded_at : null,
  })) : [];
  const history = Array.isArray(raw.history)
    ? raw.history.filter(h => woObject(h) && woObject(h.config) && Array.isArray(h.sessions)).slice(-WATCHOUT_LIMITS.ptHistory)
    : [];
  return {
    format: 'watchout-pt-v1',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    configured: typeof raw.configured === 'boolean' ? raw.configured : (Boolean(raw.config) || sessions.length > 0),
    config,
    sessions,
    history,
  };
}

function woSavePtLedger(root, doc) {
  woSaveBoundedJson(root, ['pt_ledger.json'], {
    format: 'watchout-pt-v1',
    updated_at: doc.updated_at,
    configured: doc.configured,
    config: doc.config,
    sessions: doc.sessions,
    history: doc.history.slice(-WATCHOUT_LIMITS.ptHistory),
  }, WATCHOUT_LIMITS.ptBytes);
}

function woPushPtHistory(doc, summary, nowIso) {
  doc.history.push({
    configured: doc.configured,
    config: woClone(doc.config),
    sessions: woClone(doc.sessions),
    summary,
    at: nowIso,
  });
  if (doc.history.length > WATCHOUT_LIMITS.ptHistory) {
    doc.history.splice(0, doc.history.length - WATCHOUT_LIMITS.ptHistory);
  }
}

function woProjectPtSummary(doc) {
  const completed = doc.sessions.length;
  const total = doc.config.total_sessions;
  const cycleSessions = doc.sessions.filter(s => s.session_type === 'rehab_correction' || s.session_type === 'core_training');
  const nextSuggested = cycleSessions.length >= 2
    && cycleSessions.at(-1).session_type === 'rehab_correction'
    && cycleSessions.at(-2).session_type === 'rehab_correction'
    ? 'core_training'
    : 'rehab_correction';
  return {
    configured: doc.configured,
    package_name: doc.config.package_name,
    total_sessions: total,
    completed_sessions: completed,
    remaining_sessions: Math.max(0, total - completed),
    cost_per_session_cny: total > 0 ? woRound2(doc.config.total_cost_cny / total) : 0,
    cycle_note: doc.config.cycle_note,
    next_suggested_type: nextSuggested,
    latest_session: doc.sessions.length > 0 ? {...doc.sessions.at(-1)} : null,
  };
}

function woFormatPtDiaryMarkdown(session, totalSessions) {
  const label = WATCHOUT_PT_TYPE_LABELS[session.session_type] ?? '其他训练';
  const lines = [
    `【康复私教 #${session.session_number}/${totalSessions} · ${label}】`,
    `- 重点：${session.coach_focus}`,
  ];
  if (session.movements) lines.push(`- 动作与细节：${session.movements}`);
  const feelingParts = [];
  if (session.feeling) feelingParts.push(session.feeling);
  if (session.pain_score !== null && session.pain_score !== undefined) feelingParts.push(`痛感 ${session.pain_score}/10`);
  if (feelingParts.length > 0) lines.push(`- 体感与痛感：${feelingParts.join('；')}`);
  if (session.homework) lines.push(`- 课后作业：${session.homework}`);
  return lines.join('\n');
}

export function createWatchoutTools({stateDir, now = () => Date.now(), mapError = error => error}) {
  const config = loadWatchoutConfig(stateDir);
  if (!config) return null;
  const root = config.watchout_dir;
  const stripUnusedEmpty = (raw, schemaKeys, keepNullOrEmpty = []) => {
    if (!woObject(raw) || Object.keys(raw).some(key => !schemaKeys.includes(key))) woFail('invalid_request');
    const out = {};
    for (const [key, val] of Object.entries(raw)) {
      if ((val === null || val === '') && !keepNullOrEmpty.includes(key)) continue;
      out[key] = val;
    }
    return out;
  };
  const checkArgs = (value, allowed, required = []) => {
    if (!woObject(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => value[key] === undefined)) {
      woFail('invalid_request');
    }
  };

  function watchoutToday(rawInput = {}, frontend = null) {
    const input = stripUnusedEmpty(rawInput, ['date', 'include_completed', 'include_weekly', 'include_plan']);
    checkArgs(input, ['date', 'include_completed', 'include_weekly', 'include_plan']);
    const t = now();
    const today = watchoutDayOf(t);
    if (input.date !== undefined && !watchoutValidDate(input.date)) woFail('invalid_watchout_date');
    if (input.include_completed !== undefined && typeof input.include_completed !== 'boolean') woFail('invalid_request');
    if (input.include_weekly !== undefined && typeof input.include_weekly !== 'boolean') woFail('invalid_request');
    if (input.include_plan !== undefined && typeof input.include_plan !== 'boolean') woFail('invalid_request');
    const date = input.date ?? today;
    const weekday = woWeekdayOf(date);
    const includeCompleted = input.include_completed ?? true;
    const includeWeekly = input.include_weekly ?? (weekday === 'sun');
    const includePlan = input.include_plan ?? false;
    const outline = woLoadOutline(root);
    const plan = woLoadPlan(root, includePlan);
    const state = woLoadState(root);
    const day = woLoadDay(root, date);
    const mode = woProjectMode(day.mode, t);
    const anchors = woResolveAnchors(outline, day, date);
    const overridesDoc = woLoadOverrides(root);
    const activeOverrides = woFilterActiveOverrides(overridesDoc.items, date).map(woProjectOverride);
    const allOutline = woProjectOutline(outline, day, {date, today, nowMs: t, anchors, state, overrides: overridesDoc.items});
    const allItems = woProjectItems(day.items, t);
    const weekly = woComputeWeeklyMetrics(root, outline, date, day);
    const activeLessons = woProjectActiveLessons(woLoadLessons(root), anchors, weekday, {projectedOutline: allOutline, projectedItems: allItems});
    const weightSummary = woBuildWeightSummary(woLoadWeight(root), date);
    const ptSummary = woProjectPtSummary(woLoadPtLedger(root));
    const workout = woLoadWorkout(root);
    const activeWorkout = workout && workout.date === date && workout.status === 'active' ? woProjectWorkout(workout) : null;
    const counts = {
      overdue: allOutline.filter(i => i.due_state === 'overdue').length,
      due: allOutline.filter(i => i.due_state === 'due').length,
      upcoming: allOutline.filter(i => i.due_state === 'upcoming').length,
      snoozed: allOutline.filter(i => i.due_state === 'snoozed').length,
      done: allOutline.filter(i => i.due_state === 'done').length,
      skipped: allOutline.filter(i => i.due_state === 'skipped').length,
      pending_items: allItems.filter(i => i.status === 'pending').length,
    };
    const outlineItems = includeCompleted ? allOutline : allOutline.filter(i => i.due_state !== 'done' && i.due_state !== 'skipped');
    const tempItems = includeCompleted ? allItems : allItems.filter(i => i.status !== 'done' && i.status !== 'dropped');
    const callBrief = date === today ? woConsumeCallBrief(root, frontend, t) : null;
    return {
      date,
      weekday,
      today,
      now: woIsoLocal(t),
      wake_at: day.wake_at,
      anchors,
      mode,
      outline_loaded: outline.loaded,
      outline_schema: outline.schema,
      outline_updated_at: outline.updated_at,
      main_line: outline.main_line,
      outline_items: outlineItems,
      rules: woProjectRules(outline, date),
      progressions: woProjectProgressions(outline, state),
      red_flags: outline.red_flags,
      metrics_today: woClone(day.metrics),
      metric_alerts: weekly.alerts,
      ...(includeWeekly ? {weekly_metrics: weekly} : {}),
      items: tempItems,
      active_lessons: activeLessons,
      active_overrides: activeOverrides,
      weight_summary: weightSummary,
      pt_summary: ptSummary,
      active_workout: activeWorkout,
      counts,
      call_brief: callBrief,
      plan_available: plan.available,
      ...(plan.available && !includePlan
        ? {coach_hint: '用户若请求语音带练/跟练或询问具体动作做法、退阶与禁忌，请传 include_plan=true 获取完整训练计划全文与一步一报带练规范。'}
        : {}),
      ...(includePlan ? {plan_markdown: plan.markdown, coach_guide: WATCHOUT_COACH_GUIDE} : {}),
    };
  }

  function woResolveTarget(outline, day, {id, query, action, nowMs, date, projectedOutline = null}) {
    const hasId = id !== undefined, hasQuery = query !== undefined;
    if (hasId === hasQuery) woFail('invalid_request');
    const weekday = woWeekdayOf(date);
    const enabledOutline = projectedOutline ?? outline.items.filter(i => i.enabled && woMatchesWeekday(i.days, weekday));
    if (hasId) {
      if (typeof id !== 'string' || !WATCHOUT_ID_RE.test(id)) woFail('invalid_watchout_id');
      const temp = day.items.find(i => i.id === id);
      if (temp) return {source: 'temp', item: temp};
      const outItem = enabledOutline.find(i => i.id === id);
      if (outItem) return {source: 'outline', item: outItem};
      woFail('watchout_item_not_found');
    }
    const needle = woCleanText(query, 1, 160, 'invalid_watchout_query').toLowerCase();
    const projectedTemp = woProjectItems(day.items, nowMs);
    const tempById = new Map(day.items.map(i => [i.id, i]));
    const candidates = [
      ...(action === 'delete' ? [] : enabledOutline.map(i => {
        const st = day.outline_status[i.id]?.status ?? 'pending';
        return {source: 'outline', item: i, active: st !== 'done' && st !== 'skipped'};
      })),
      ...projectedTemp.map(p => ({source: 'temp', item: tempById.get(p.id), active: p.status !== 'done' && p.status !== 'dropped'})),
    ].filter(c => c.item.title.toLowerCase().includes(needle));
    if (candidates.length === 0) woFail('watchout_item_not_found');
    if (candidates.length === 1) return candidates[0];
    const preferred = candidates.filter(c => action === 'reopen' ? !c.active : c.active);
    if (preferred.length === 1) return preferred[0];
    woFail('watchout_item_ambiguous');
  }

  function watchoutItem(rawInput = {}) {
    const allItemKeys = [
      'action', 'id', 'query', 'title', 'kind', 'tier', 'minutes', 'due_in_minutes', 'due_at',
      'trigger_event', 'note', 'mode', 'time', 'metric', 'value', 'delta', 'stage_key', 'stage_index', 'direction',
      'focus_note', 'outline_item_id', 'workout_steps', 'step_index', 'replace_step', 'append_step', 'skip_step', 'completed',
      'date',
    ];
    const keepForUpdate = rawInput?.action === 'update' ? ['action', 'due_at', 'trigger_event', 'note'] : ['action'];
    const input = stripUnusedEmpty(rawInput, allItemKeys, keepForUpdate);
    checkArgs(input, allItemKeys, ['action']);
    const action = input.action;
    if (!WATCHOUT_ITEM_ACTIONS.includes(action)) woFail('invalid_watchout_action');
    const t = now(), nowIso = woIsoLocal(t), today = watchoutDayOf(t);
    if (input.date !== undefined && !watchoutValidDate(input.date)) woFail('invalid_watchout_date');
    const date = input.date ?? today;
    const day = woLoadDay(root, date);

    if (action === 'workout_undo') {
      checkArgs(input, ['action', 'date'], ['action']);
      const workout = woLoadWorkout(root);
      if (!workout || workout.date !== date || workout.history.length === 0) woFail('watchout_nothing_to_undo');
      const snap = workout.history.pop();
      workout.status = snap.status;
      workout.focus_note = snap.focus_note ?? null;
      workout.steps = snap.steps;
      workout.current_step_index = snap.current_step_index ?? null;
      workout.current_set = snap.current_set ?? null;
      workout.ended_at = snap.ended_at ?? null;
      workout.updated_at = nowIso;
      woSaveWorkout(root, workout);
      return {
        action: 'workout_undo',
        date,
        undone: snap.summary ?? '上一步训练变更',
        workout: woProjectWorkout(workout),
        recorded: true,
      };
    }

    if (action === 'undo_last') {
      checkArgs(input, ['action', 'date'], ['action']);
      if (day.history.length > 0) {
        const snap = day.history.pop();
        if (snap.state_undo) {
          const state = woLoadState(root);
          if (state.history.length > 0) {
            const stateSnap = state.history.pop();
            state.stages = stateSnap.stages;
            state.updated_at = nowIso;
            woSaveState(root, state);
          }
        } else {
          day.wake_at = woValidTime(snap.wake_at) ? snap.wake_at : null;
          day.wake_note = typeof snap.wake_note === 'string' ? snap.wake_note : null;
          day.outline_status = snap.outline_status;
          day.metrics = woNormalizeDayMetrics(snap.metrics);
          day.items = snap.items;
          day.mode = snap.mode;
        }
        woSaveDay(root, day);
        return {action: 'undo_last', date, undone: snap.summary ?? '上一条变更', mode: woProjectMode(day.mode, t), recorded: true};
      }
      const state = woLoadState(root);
      if (state.history.length > 0) {
        const stateSnap = state.history.pop();
        state.stages = stateSnap.stages;
        state.updated_at = nowIso;
        woSaveState(root, state);
        return {action: 'undo_last', date, undone: stateSnap.summary ?? '上一条阶段变更', mode: woProjectMode(day.mode, t), recorded: true};
      }
      woFail('watchout_nothing_to_undo');
    }

    if (action === 'set_mode') {
      checkArgs(input, ['action', 'mode', 'minutes', 'note', 'date'], ['action', 'mode']);
      if (!WATCHOUT_MODES.includes(input.mode)) woFail('invalid_watchout_mode');
      if (input.mode === 'normal' && input.minutes !== undefined) woFail('invalid_request');
      let until = null;
      if (input.minutes !== undefined) {
        if (!Number.isSafeInteger(input.minutes) || input.minutes < 5 || input.minutes > 1440) woFail('invalid_watchout_minutes');
        until = woIsoLocal(t + input.minutes * 60000);
      }
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note') ?? null;
      woPushDayHistory(day, `set_mode:${input.mode}`, nowIso);
      day.mode = {current: input.mode, updated_at: nowIso, until, note};
      woSaveDay(root, day);
      return {action: 'set_mode', date, mode: woProjectMode(day.mode, t), recorded: true};
    }

    const outline = woLoadOutline(root);

    if (action === 'wake') {
      checkArgs(input, ['action', 'time', 'note', 'date'], ['action']);
      let wakeTime;
      if (input.time !== undefined) {
        if (!woValidTime(input.time)) woFail('invalid_watchout_time');
        wakeTime = input.time;
      } else {
        wakeTime = woLocal(t).time;
      }
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note');
      woPushDayHistory(day, `wake:${wakeTime}`, nowIso);
      day.wake_at = wakeTime;
      if (note !== undefined) day.wake_note = note;
      woSaveDay(root, day);
      const state = woLoadState(root);
      const anchors = woResolveAnchors(outline, day, date);
      const overridesDoc = woLoadOverrides(root);
      const outlineItems = woProjectOutline(outline, day, {date, today, nowMs: t, anchors, state, overrides: overridesDoc.items});
      return {
        action: 'wake',
        date,
        wake_at: day.wake_at,
        anchors,
        outline_items: outlineItems,
        recorded: true,
      };
    }

    if (action === 'log_metric') {
      checkArgs(input, ['action', 'metric', 'value', 'delta', 'note', 'date'], ['action', 'metric']);
      if (typeof input.metric !== 'string' || !WATCHOUT_ID_RE.test(input.metric)) woFail('invalid_watchout_metric');
      const hasValue = input.value !== undefined, hasDelta = input.delta !== undefined;
      if (hasValue === hasDelta) woFail('invalid_request');
      const rawNum = hasValue ? input.value : input.delta;
      if (typeof rawNum !== 'number' || !Number.isFinite(rawNum) || Math.abs(rawNum) > 1e9) {
        woFail('invalid_watchout_metric_value');
      }
      const prev = day.metrics[input.metric] ?? null;
      if (!prev && Object.keys(day.metrics).length >= WATCHOUT_LIMITS.dayMetrics) {
        woFail('watchout_day_metrics_full');
      }
      const nextVal = woRoundMetric(hasValue ? input.value : (prev ? prev.value : 0) + input.delta);
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note');
      woPushDayHistory(day, `log_metric:${input.metric}:${nextVal}`, nowIso);
      day.metrics[input.metric] = {
        value: nextVal,
        updated_at: nowIso,
        note: note !== undefined ? note : (prev?.note ?? null),
      };
      woSaveDay(root, day);
      return {
        action: 'log_metric',
        date,
        metric: input.metric,
        entry: {...day.metrics[input.metric]},
        metrics_today: woClone(day.metrics),
        recorded: true,
      };
    }

    if (action === 'set_stage') {
      checkArgs(input, ['action', 'stage_key', 'stage_index', 'direction', 'note', 'date'], ['action', 'stage_key']);
      if (typeof input.stage_key !== 'string' || !WATCHOUT_ID_RE.test(input.stage_key)) woFail('invalid_watchout_stage_key');
      const hasIndex = input.stage_index !== undefined, hasDir = input.direction !== undefined;
      if (hasIndex === hasDir) woFail('invalid_request');
      if (!outline.loaded || !Object.hasOwn(outline.progressions, input.stage_key)) woFail('watchout_stage_not_found');
      const prog = outline.progressions[input.stage_key];
      const state = woLoadState(root);
      const prevProjected = woProjectProgression(input.stage_key, prog, state);
      let nextIndex;
      if (hasIndex) {
        if (!Number.isSafeInteger(input.stage_index) || input.stage_index < 0 || input.stage_index >= prog.stages.length) {
          woFail('invalid_watchout_stage_index');
        }
        nextIndex = input.stage_index;
      } else {
        if (!WATCHOUT_STAGE_DIRECTIONS.includes(input.direction)) woFail('invalid_watchout_stage_direction');
        const step = input.direction === 'advance' ? 1 : -1;
        nextIndex = Math.max(0, Math.min(prog.stages.length - 1, prevProjected.stage_index + step));
      }
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note') ?? null;
      const summary = `set_stage:${input.stage_key}:${prevProjected.stage_index}->${nextIndex}`;
      woPushStateHistory(state, summary, nowIso);
      state.stages[input.stage_key] = {
        index: nextIndex,
        updated_at: nowIso,
        note,
      };
      state.updated_at = nowIso;
      woSaveState(root, state);
      woPushDayHistory(day, summary, nowIso, {stateUndo: true});
      woSaveDay(root, day);
      return {
        action: 'set_stage',
        stage_key: input.stage_key,
        previous_index: prevProjected.stage_index,
        stage_index: nextIndex,
        progression: woProjectProgression(input.stage_key, prog, state),
        recorded: true,
      };
    }

    if (action === 'workout_start') {
      checkArgs(input, ['action', 'title', 'workout_steps', 'focus_note', 'outline_item_id', 'note', 'date'], ['action', 'title', 'workout_steps']);
      const title = woCleanText(input.title, 1, 160, 'invalid_watchout_title');
      if (!Array.isArray(input.workout_steps) || input.workout_steps.length === 0 || input.workout_steps.length > WATCHOUT_LIMITS.workoutSteps) {
        woFail('invalid_watchout_workout_steps');
      }
      const focusNote = woOptionalText(input.focus_note ?? input.note, 240, 'invalid_watchout_focus_note') ?? null;
      let outlineItemId = null;
      if (input.outline_item_id !== undefined) {
        if (typeof input.outline_item_id !== 'string' || !WATCHOUT_ID_RE.test(input.outline_item_id)) {
          woFail('invalid_watchout_id');
        }
        outlineItemId = input.outline_item_id;
      }
      const steps = input.workout_steps.map((rawStep, idx) => {
        const parsed = woNormalizeWorkoutStepInput(rawStep);
        return {
          index: idx,
          title: parsed.title,
          sets: parsed.sets,
          reps: parsed.reps,
          duration_seconds: parsed.duration_seconds,
          cue: parsed.cue,
          completed_sets: 0,
          status: idx === 0 ? 'active' : 'pending',
          note: null,
        };
      });
      const workout = {
        format: 'watchout-workout-v1',
        session_id: 'wk_' + woCrypto.randomBytes(6).toString('hex'),
        date,
        status: 'active',
        title,
        focus_note: focusNote,
        outline_item_id: outlineItemId,
        steps,
        current_step_index: 0,
        current_set: 1,
        started_at: nowIso,
        updated_at: nowIso,
        ended_at: null,
        history: [],
      };
      woSaveWorkout(root, workout);
      return {action: 'workout_start', date, workout: woProjectWorkout(workout), recorded: true};
    }

    if (action === 'workout_advance') {
      checkArgs(input, ['action', 'skip_step', 'note', 'date'], ['action']);
      if (input.skip_step !== undefined && typeof input.skip_step !== 'boolean') woFail('invalid_request');
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note');
      const workout = woLoadWorkout(root);
      if (!workout || workout.date !== date || workout.status !== 'active') woFail('watchout_no_active_workout');
      const curIdx = workout.current_step_index;
      const step = curIdx !== null ? workout.steps[curIdx] : null;
      if (!step || step.status !== 'active') woFail('watchout_no_active_workout');

      const skipStep = input.skip_step === true;
      woPushWorkoutHistory(workout, skipStep ? `skip_step:${curIdx}:${step.title}` : `advance:${curIdx}:${step.completed_sets + 1}/${step.sets}`, nowIso);
      if (note !== undefined) step.note = note;
      let outlineMarkedDone = false;

      let stepFinished = false;
      if (skipStep) {
        step.status = 'skipped';
        stepFinished = true;
      } else {
        step.completed_sets += 1;
        if (step.completed_sets < step.sets) {
          workout.current_set = step.completed_sets + 1;
        } else {
          step.completed_sets = step.sets;
          step.status = 'done';
          stepFinished = true;
        }
      }
      if (stepFinished) {
        const nextStep = workout.steps.find((s, i) => i > curIdx && s.status === 'pending')
          ?? workout.steps.find(s => s.status === 'pending')
          ?? null;
        if (nextStep) {
          nextStep.status = 'active';
          workout.current_step_index = nextStep.index;
          workout.current_set = nextStep.completed_sets + 1;
        } else {
          workout.status = 'completed';
          workout.ended_at = nowIso;
          workout.current_step_index = null;
          workout.current_set = null;
          outlineMarkedDone = woMarkOutlineDoneIfLinked(root, outline, date, workout.outline_item_id, nowIso);
        }
      }
      workout.updated_at = nowIso;
      woSaveWorkout(root, workout);
      return {
        action: 'workout_advance',
        date,
        workout: woProjectWorkout(workout),
        ...(outlineMarkedDone ? {outline_marked_done: true} : {}),
        recorded: true,
      };
    }

    if (action === 'workout_adjust') {
      checkArgs(input, ['action', 'focus_note', 'step_index', 'replace_step', 'append_step', 'note', 'date'], ['action']);
      if (input.focus_note === undefined && input.replace_step === undefined && input.append_step === undefined && input.note === undefined) {
        woFail('invalid_request');
      }
      const workout = woLoadWorkout(root);
      if (!workout || workout.date !== date || workout.status !== 'active') woFail('watchout_no_active_workout');
      const focusNote = input.focus_note !== undefined ? woOptionalText(input.focus_note, 240, 'invalid_watchout_focus_note') : undefined;
      const note = input.note !== undefined ? woOptionalText(input.note, 300, 'invalid_watchout_note') : undefined;
      const targetIdx = input.step_index !== undefined ? input.step_index : workout.current_step_index;
      if ((input.step_index !== undefined || input.replace_step !== undefined)
        && (!Number.isSafeInteger(targetIdx) || targetIdx < 0 || targetIdx >= workout.steps.length)) {
        woFail('invalid_watchout_step_index');
      }
      const replacedSpec = input.replace_step !== undefined ? woNormalizeWorkoutStepInput(input.replace_step) : null;
      const appendedSpec = input.append_step !== undefined ? woNormalizeWorkoutStepInput(input.append_step) : null;
      if (appendedSpec && workout.steps.length >= WATCHOUT_LIMITS.workoutSteps) woFail('watchout_workout_steps_full');

      woPushWorkoutHistory(workout, `adjust:${replacedSpec ? 'replace#' + targetIdx : ''}${appendedSpec ? '+append' : ''}${focusNote !== undefined ? '+focus' : ''}`, nowIso);
      if (focusNote !== undefined) workout.focus_note = focusNote;
      if (replacedSpec) {
        const target = workout.steps[targetIdx];
        const nextCompleted = target.status === 'done'
          ? replacedSpec.sets
          : Math.min(target.completed_sets, replacedSpec.sets - 1);
        workout.steps[targetIdx] = {
          index: targetIdx,
          title: replacedSpec.title,
          sets: replacedSpec.sets,
          reps: replacedSpec.reps,
          duration_seconds: replacedSpec.duration_seconds,
          cue: replacedSpec.cue,
          completed_sets: nextCompleted,
          status: target.status,
          note: note !== undefined ? note : target.note,
        };
        if (targetIdx === workout.current_step_index && target.status === 'active') {
          workout.current_set = nextCompleted + 1;
        }
      } else if (note !== undefined && Number.isSafeInteger(targetIdx) && workout.steps[targetIdx]) {
        workout.steps[targetIdx].note = note;
      }
      if (appendedSpec) {
        workout.steps.push({
          index: workout.steps.length,
          title: appendedSpec.title,
          sets: appendedSpec.sets,
          reps: appendedSpec.reps,
          duration_seconds: appendedSpec.duration_seconds,
          cue: appendedSpec.cue,
          completed_sets: 0,
          status: 'pending',
          note: null,
        });
      }
      workout.updated_at = nowIso;
      woSaveWorkout(root, workout);
      return {action: 'workout_adjust', date, workout: woProjectWorkout(workout), recorded: true};
    }

    if (action === 'workout_end') {
      checkArgs(input, ['action', 'completed', 'note', 'date'], ['action']);
      if (input.completed !== undefined && typeof input.completed !== 'boolean') woFail('invalid_request');
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note');
      const workout = woLoadWorkout(root);
      if (!workout || workout.date !== date || workout.status !== 'active') woFail('watchout_no_active_workout');
      const completed = input.completed === true;
      woPushWorkoutHistory(workout, `end:${completed ? 'completed' : 'ended'}`, nowIso);
      if (note !== undefined && workout.current_step_index !== null && workout.steps[workout.current_step_index]) {
        workout.steps[workout.current_step_index].note = note;
      }
      workout.status = completed ? 'completed' : 'ended';
      workout.ended_at = nowIso;
      workout.updated_at = nowIso;
      workout.current_step_index = null;
      workout.current_set = null;
      const outlineMarkedDone = completed
        ? woMarkOutlineDoneIfLinked(root, outline, date, workout.outline_item_id, nowIso)
        : false;
      woSaveWorkout(root, workout);
      return {
        action: 'workout_end',
        date,
        workout: woProjectWorkout(workout),
        ...(outlineMarkedDone ? {outline_marked_done: true} : {}),
        recorded: true,
      };
    }

    if (['done', 'reopen', 'snooze', 'skip'].includes(action)) {
      const allowed = action === 'snooze'
        ? ['action', 'id', 'query', 'minutes', 'note', 'date']
        : ['action', 'id', 'query', 'note', 'date'];
      checkArgs(input, allowed, ['action']);
      let snoozeUntil = null;
      if (action === 'snooze') {
        const mins = input.minutes ?? 20;
        if (!Number.isSafeInteger(mins) || mins < 5 || mins > 720) woFail('invalid_watchout_minutes');
        snoozeUntil = woIsoLocal(t + mins * 60000);
      }
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note');
      const state = woLoadState(root);
      const overridesDoc = woLoadOverrides(root);
      const currentProjected = woProjectOutline(outline, day, {date, today, nowMs: t, state, overrides: overridesDoc.items});
      const target = woResolveTarget(outline, day, {id: input.id, query: input.query, action, nowMs: t, date, projectedOutline: currentProjected});
      woPushDayHistory(day, `${action}:${target.item.id}:${target.item.title}`, nowIso);
      if (target.source === 'outline') {
        const prev = day.outline_status[target.item.id];
        const status = action === 'done' ? 'done' : action === 'reopen' ? 'pending' : action === 'snooze' ? 'snoozed' : 'skipped';
        day.outline_status[target.item.id] = {
          status,
          updated_at: nowIso,
          snooze_until: snoozeUntil,
          note: note !== undefined ? note : (prev?.note ?? null),
        };
        woSaveDay(root, day);
        const projected = woProjectOutline(outline, day, {date, today, nowMs: t, state, overrides: overridesDoc.items}).find(i => i.id === target.item.id);
        return {action, date, source: 'outline', item: projected, recorded: true};
      }
      const tempStatus = action === 'done' ? 'done' : action === 'reopen' ? 'pending' : action === 'snooze' ? 'snoozed' : 'dropped';
      target.item.status = tempStatus;
      target.item.snooze_until = snoozeUntil;
      if (note !== undefined) target.item.note = note;
      target.item.updated_at = nowIso;
      woSaveDay(root, day);
      const projected = woProjectItems([target.item], t)[0];
      return {action, date, source: 'temp', item: projected, recorded: true};
    }

    if (action === 'add') {
      checkArgs(input, ['action', 'title', 'kind', 'tier', 'due_in_minutes', 'due_at', 'trigger_event', 'note', 'date'], ['action', 'title']);
      if (input.due_in_minutes !== undefined && input.due_at !== undefined) woFail('invalid_request');
      if (day.items.length >= WATCHOUT_LIMITS.dayItems) woFail('watchout_day_items_full');
      const title = woCleanText(input.title, 1, 160, 'invalid_watchout_title');
      const kind = input.kind ?? 'followup';
      if (!WATCHOUT_ITEM_KINDS.includes(kind)) woFail('invalid_watchout_kind');
      const tier = input.tier ?? 'B';
      if (!WATCHOUT_TIERS.includes(tier)) woFail('invalid_watchout_tier');
      let dueAt = null;
      if (input.due_in_minutes !== undefined) {
        if (!Number.isSafeInteger(input.due_in_minutes) || input.due_in_minutes < 1 || input.due_in_minutes > 1440) woFail('invalid_watchout_minutes');
        dueAt = woIsoLocal(t + input.due_in_minutes * 60000);
      } else if (input.due_at !== undefined && input.due_at !== null) {
        if (!woValidIso(input.due_at)) woFail('invalid_watchout_due_at');
        dueAt = input.due_at;
      }
      const triggerEvent = woOptionalText(input.trigger_event, 120, 'invalid_watchout_trigger_event') ?? null;
      const note = woOptionalText(input.note, 300, 'invalid_watchout_note') ?? null;
      const outlineIds = new Set([...outline.items.map(i => i.id), ...(outline.rules ?? []).map(r => r.id)]);
      let id;
      do { id = 'wo_' + woCrypto.randomBytes(6).toString('hex'); } while (outlineIds.has(id) || day.items.some(i => i.id === id));
      const created = {
        id,
        title,
        kind,
        tier,
        status: 'pending',
        trigger_event: triggerEvent,
        due_at: dueAt,
        snooze_until: null,
        note,
        created_at: nowIso,
        updated_at: nowIso,
      };
      woPushDayHistory(day, `add:${id}:${title}`, nowIso);
      day.items.push(created);
      woSaveDay(root, day);
      return {action: 'add', date, item: woProjectItems([created], t)[0], recorded: true};
    }

    if (action === 'update') {
      checkArgs(input, ['action', 'id', 'title', 'kind', 'tier', 'due_in_minutes', 'due_at', 'trigger_event', 'note', 'date'], ['action', 'id']);
      if (typeof input.id !== 'string' || !WATCHOUT_ID_RE.test(input.id)) woFail('invalid_watchout_id');
      if (input.due_in_minutes !== undefined && input.due_at !== undefined) woFail('invalid_request');
      const patchKeys = ['title', 'kind', 'tier', 'due_in_minutes', 'due_at', 'trigger_event', 'note'];
      if (!patchKeys.some(k => input[k] !== undefined)) woFail('invalid_request');
      const item = day.items.find(i => i.id === input.id);
      if (!item) {
        if (outline.items.some(i => i.id === input.id) || (outline.rules ?? []).some(r => r.id === input.id)) {
          woFail('watchout_outline_readonly');
        }
        woFail('watchout_item_not_found');
      }
      const nextTitle = input.title !== undefined ? woCleanText(input.title, 1, 160, 'invalid_watchout_title') : item.title;
      const nextKind = input.kind !== undefined ? input.kind : item.kind;
      if (!WATCHOUT_ITEM_KINDS.includes(nextKind)) woFail('invalid_watchout_kind');
      const nextTier = input.tier !== undefined ? input.tier : item.tier;
      if (!WATCHOUT_TIERS.includes(nextTier)) woFail('invalid_watchout_tier');
      let nextDueAt = item.due_at;
      if (input.due_in_minutes !== undefined) {
        if (!Number.isSafeInteger(input.due_in_minutes) || input.due_in_minutes < 1 || input.due_in_minutes > 1440) woFail('invalid_watchout_minutes');
        nextDueAt = woIsoLocal(t + input.due_in_minutes * 60000);
      } else if (input.due_at !== undefined) {
        if (input.due_at === null || input.due_at === '') nextDueAt = null;
        else if (!woValidIso(input.due_at)) woFail('invalid_watchout_due_at');
        else nextDueAt = input.due_at;
      }
      const nextTrigger = input.trigger_event !== undefined
        ? (input.trigger_event === '' ? null : woOptionalText(input.trigger_event, 120, 'invalid_watchout_trigger_event'))
        : item.trigger_event;
      const nextNote = input.note !== undefined
        ? (input.note === '' ? null : woOptionalText(input.note, 300, 'invalid_watchout_note'))
        : item.note;
      woPushDayHistory(day, `update:${item.id}:${item.title}`, nowIso);
      item.title = nextTitle;
      item.kind = nextKind;
      item.tier = nextTier;
      item.due_at = nextDueAt;
      item.trigger_event = nextTrigger;
      item.note = nextNote;
      item.updated_at = nowIso;
      woSaveDay(root, day);
      return {action: 'update', date, item: woProjectItems([item], t)[0], recorded: true};
    }

    // action === 'delete'
    checkArgs(input, ['action', 'id', 'query', 'date'], ['action']);
    if (input.id !== undefined && (outline.items.some(i => i.id === input.id) || (outline.rules ?? []).some(r => r.id === input.id))
      && !day.items.some(i => i.id === input.id)) {
      woFail('watchout_outline_readonly');
    }
    const target = woResolveTarget(outline, day, {id: input.id, query: input.query, action: 'delete', nowMs: t, date});
    const idx = day.items.findIndex(i => i.id === target.item.id);
    if (idx < 0) woFail('watchout_item_not_found');
    woPushDayHistory(day, `delete:${target.item.id}:${target.item.title}`, nowIso);
    const [removed] = day.items.splice(idx, 1);
    woSaveDay(root, day);
    return {action: 'delete', date, removed, recorded: true};
  }

  function watchoutLesson(rawInput = {}) {
    if (!woObject(rawInput)) woFail('invalid_request');
    const allLessonKeys = [
      'action', 'id', 'trigger', 'advice', 'category', 'app_packages', 'app_names', 'cooldown_minutes', 'enabled', 'time', 'days',
      'linked_event', 'lead_minutes',
      'include_disabled', 'target_frontend', 'purpose', 'checklist_ids', 'opening_hint', 'ttl_minutes',
    ];
    const keepForUpdate = rawInput.action === 'update' ? ['time', 'days', 'linked_event', 'lead_minutes'] : [];
    const input = stripUnusedEmpty(rawInput, allLessonKeys, keepForUpdate);
    const action = input.action ?? 'list';
    if (!WATCHOUT_LESSON_ACTIONS.includes(action)) woFail('invalid_watchout_lesson_action');
    const t = now(), nowIso = woIsoLocal(t);

    if (action === 'set_call_brief') {
      checkArgs(input, ['action', 'target_frontend', 'purpose', 'checklist_ids', 'opening_hint', 'ttl_minutes'], ['purpose']);
      const targetFrontend = input.target_frontend ?? 'any';
      if (!WATCHOUT_TARGET_FRONTENDS.includes(targetFrontend)) woFail('invalid_watchout_target_frontend');
      const purpose = woCleanText(input.purpose, 1, 400, 'invalid_watchout_purpose');
      const ttl = input.ttl_minutes ?? 5;
      if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 30) woFail('invalid_watchout_ttl');
      let checklistIds = [];
      if (input.checklist_ids !== undefined) {
        if (!Array.isArray(input.checklist_ids) || input.checklist_ids.length > WATCHOUT_LIMITS.checklistIds
          || input.checklist_ids.some(id => typeof id !== 'string' || !WATCHOUT_ID_RE.test(id))) {
          woFail('invalid_watchout_checklist_ids');
        }
        checklistIds = [...new Set(input.checklist_ids)];
      }
      const openingHint = woOptionalText(input.opening_hint, 240, 'invalid_watchout_opening_hint') ?? null;
      const brief = {
        id: 'cb_' + woCrypto.randomBytes(6).toString('hex'),
        target_frontend: targetFrontend,
        purpose,
        checklist_ids: checklistIds,
        opening_hint: openingHint,
        created_at: nowIso,
        expires_at: woIsoLocal(t + ttl * 60000),
        consumed_at: null,
        consumed_by: null,
      };
      woWriteAtomic(root, ['call_brief.json'], JSON.stringify({format: 'watchout-call-brief-v1', ...brief}, null, 2) + '\n');
      return {action: 'set_call_brief', call_brief: brief, recorded: true};
    }

    if (action === 'clear_call_brief') {
      checkArgs(input, ['action']);
      const cleared = woRemoveFile(root, ['call_brief.json']);
      return {action: 'clear_call_brief', cleared, recorded: true};
    }

    const doc = woLoadLessons(root);
    if (action === 'list') {
      checkArgs(input, ['action', 'include_disabled']);
      if (input.include_disabled !== undefined && typeof input.include_disabled !== 'boolean') woFail('invalid_request');
      const includeDisabled = input.include_disabled ?? true;
      const lessons = includeDisabled ? doc.items : doc.items.filter(i => i.enabled);
      const brief = woLoadCallBrief(root);
      const activeBrief = brief && brief.consumed_at === null && t < Date.parse(brief.expires_at)
        ? {id: brief.id, target_frontend: brief.target_frontend, expires_at: brief.expires_at}
        : null;
      return {action: 'list', updated_at: doc.updated_at, lessons, total: lessons.length, pending_call_brief: activeBrief};
    }

    if (action === 'undo_last') {
      checkArgs(input, ['action']);
      if (!doc.history.length) woFail('watchout_nothing_to_undo');
      const snap = doc.history.pop();
      doc.items = snap.items;
      doc.updated_at = nowIso;
      woSaveLessons(root, doc);
      return {action: 'undo_last', undone: snap.summary ?? '上一条教训变更', total: doc.items.length, recorded: true};
    }

    const pushHistory = summary => {
      doc.history.push({items: woClone(doc.items), summary, at: nowIso});
      if (doc.history.length > WATCHOUT_LIMITS.lessonsHistory) {
        doc.history.splice(0, doc.history.length - WATCHOUT_LIMITS.lessonsHistory);
      }
    };

    if (action === 'add') {
      checkArgs(input, ['action', 'trigger', 'advice', 'category', 'app_packages', 'app_names', 'cooldown_minutes', 'enabled', 'time', 'days', 'linked_event', 'lead_minutes'], ['trigger', 'advice']);
      if (doc.items.length >= WATCHOUT_LIMITS.lessons) woFail('watchout_lessons_full');
      const trigger = woCleanText(input.trigger, 1, 120, 'invalid_watchout_trigger');
      const advice = woCleanText(input.advice, 1, 240, 'invalid_watchout_advice');
      const category = input.category ?? 'reminder';
      if (!WATCHOUT_LESSON_CATEGORIES.includes(category)) woFail('invalid_watchout_lesson_category');
      const explicitEmptyPackages = Array.isArray(rawInput.app_packages) && rawInput.app_packages.length === 0;
      const fromNames = input.app_names !== undefined ? woResolveAppNames(input.app_names) : [];
      const hasAppNames = Array.isArray(input.app_names) && input.app_names.length > 0;
      const fromPackages = input.app_packages !== undefined ? woValidatePackages(input.app_packages) : [];
      const cooldown = input.cooldown_minutes ?? 720;
      if (!Number.isSafeInteger(cooldown) || cooldown < 0 || cooldown > 10080) woFail('invalid_watchout_cooldown');
      const enabled = input.enabled ?? true;
      if (typeof enabled !== 'boolean') woFail('invalid_request');
      const time = woParseLessonTime(input.time);
      const days = woParseLessonDays(input.days);
      const linkedEvent = woParseLinkedEvent(input.linked_event);
      const parsedLead = woParseLeadMinutes(input.lead_minutes);
      const leadMinutes = linkedEvent ? (parsedLead ?? [...WATCHOUT_DEFAULT_LEAD_MINUTES]) : parsedLead;
      let appPackages = (explicitEmptyPackages && !hasAppNames) ? [] : woMergePackages(fromPackages, fromNames);
      if (appPackages.length === 0 && time === null && linkedEvent === null && !explicitEmptyPackages) {
        const detected = woMatchAliasPackages(trigger);
        if (detected.length > 0) {
          appPackages = woMergePackages(detected);
        } else if (category === 'food_blacklist' || category === 'food_whitelist') {
          appPackages = [...WATCHOUT_TAKEAWAY_PACKAGES];
        }
      }
      let id;
      do { id = 'ls_' + woCrypto.randomBytes(6).toString('hex'); } while (doc.items.some(i => i.id === id));
      const lesson = {
        id,
        trigger,
        advice,
        category,
        app_packages: appPackages,
        cooldown_minutes: cooldown,
        enabled,
        time,
        days,
        linked_event: linkedEvent,
        lead_minutes: leadMinutes,
        created_at: nowIso,
        updated_at: nowIso,
      };
      pushHistory(`add:${id}:${trigger}`);
      doc.items.push(lesson);
      doc.updated_at = nowIso;
      woSaveLessons(root, doc);
      return {action: 'add', lesson, recorded: true};
    }

    if (action === 'update') {
      checkArgs(input, ['action', 'id', 'trigger', 'advice', 'category', 'app_packages', 'app_names', 'cooldown_minutes', 'enabled', 'time', 'days', 'linked_event', 'lead_minutes'], ['id']);
      if (typeof input.id !== 'string' || !WATCHOUT_LESSON_ID_RE.test(input.id)) woFail('invalid_watchout_lesson_id');
      const resolvedFromNames = input.app_names !== undefined ? woResolveAppNames(input.app_names) : null;
      const hasAppNames = Array.isArray(input.app_names) && input.app_names.length > 0;
      if (!['trigger', 'advice', 'category', 'app_packages', 'cooldown_minutes', 'enabled', 'time', 'days', 'linked_event', 'lead_minutes'].some(k => input[k] !== undefined) && !hasAppNames) {
        woFail('invalid_request');
      }
      const lesson = doc.items.find(i => i.id === input.id);
      if (!lesson) woFail('watchout_lesson_not_found');
      const nextTrigger = input.trigger !== undefined ? woCleanText(input.trigger, 1, 120, 'invalid_watchout_trigger') : lesson.trigger;
      const nextAdvice = input.advice !== undefined ? woCleanText(input.advice, 1, 240, 'invalid_watchout_advice') : lesson.advice;
      let nextCategory = WATCHOUT_LESSON_CATEGORIES.includes(lesson.category) ? lesson.category : 'reminder';
      if (input.category !== undefined) {
        if (!WATCHOUT_LESSON_CATEGORIES.includes(input.category)) woFail('invalid_watchout_lesson_category');
        nextCategory = input.category;
      }
      let nextPackages = lesson.app_packages;
      if (hasAppNames) {
        const directPkgs = input.app_packages !== undefined ? woValidatePackages(input.app_packages) : [];
        nextPackages = woMergePackages(directPkgs, resolvedFromNames);
      } else if (input.app_packages !== undefined) {
        nextPackages = woValidatePackages(input.app_packages);
      }
      let nextCooldown = lesson.cooldown_minutes;
      if (input.cooldown_minutes !== undefined) {
        if (!Number.isSafeInteger(input.cooldown_minutes) || input.cooldown_minutes < 0 || input.cooldown_minutes > 10080) {
          woFail('invalid_watchout_cooldown');
        }
        nextCooldown = input.cooldown_minutes;
      }
      if (input.enabled !== undefined && typeof input.enabled !== 'boolean') woFail('invalid_request');
      const nextEnabled = input.enabled ?? lesson.enabled;
      const nextTime = input.time !== undefined ? woParseLessonTime(input.time) : (lesson.time ?? null);
      const nextDays = input.days !== undefined ? woParseLessonDays(input.days) : (lesson.days ?? null);
      const nextLinkedEvent = input.linked_event !== undefined ? woParseLinkedEvent(input.linked_event) : (lesson.linked_event ?? null);
      let nextLeadMinutes;
      if (input.lead_minutes !== undefined) {
        nextLeadMinutes = woParseLeadMinutes(input.lead_minutes);
      } else if (input.linked_event !== undefined && nextLinkedEvent === null) {
        nextLeadMinutes = null;
      } else if (nextLinkedEvent !== null && !(Array.isArray(lesson.lead_minutes) && lesson.lead_minutes.length > 0)) {
        nextLeadMinutes = [...WATCHOUT_DEFAULT_LEAD_MINUTES];
      } else {
        nextLeadMinutes = lesson.lead_minutes ?? null;
      }
      pushHistory(`update:${lesson.id}:${lesson.trigger}`);
      lesson.trigger = nextTrigger;
      lesson.advice = nextAdvice;
      lesson.category = nextCategory;
      lesson.app_packages = nextPackages;
      lesson.cooldown_minutes = nextCooldown;
      lesson.enabled = nextEnabled;
      lesson.time = nextTime;
      lesson.days = nextDays;
      lesson.linked_event = nextLinkedEvent;
      lesson.lead_minutes = nextLeadMinutes;
      lesson.updated_at = nowIso;
      doc.updated_at = nowIso;
      woSaveLessons(root, doc);
      return {action: 'update', lesson: {...lesson}, recorded: true};
    }

    // action === 'delete'
    checkArgs(input, ['action', 'id'], ['id']);
    if (typeof input.id !== 'string' || !WATCHOUT_LESSON_ID_RE.test(input.id)) woFail('invalid_watchout_lesson_id');
    const idx = doc.items.findIndex(i => i.id === input.id);
    if (idx < 0) woFail('watchout_lesson_not_found');
    pushHistory(`delete:${doc.items[idx].id}:${doc.items[idx].trigger}`);
    const [removed] = doc.items.splice(idx, 1);
    doc.updated_at = nowIso;
    woSaveLessons(root, doc);
    return {action: 'delete', removed, recorded: true};
  }

  function watchoutPlan(rawInput = {}) {
    if (!woObject(rawInput)) woFail('invalid_request');
    const allPlanKeys = [
      'action', 'date', 'id', 'title',
      'plan_mode', 'section_heading', 'content',
      'outline_item', 'wake_weekday', 'wake_weekend', 'noon_weekday', 'bed_fixed',
      'start_date', 'end_date', 'days', 'blocked_window', 'suppress_item_ids', 'inject_items', 'enabled', 'include_expired',
      'skip_item_ids', 'skip_query', 'add_item',
      'package_name', 'total_sessions', 'total_cost_cny', 'cycle_note',
      'session_number', 'session_type', 'coach_focus', 'movements', 'feeling', 'pain_score', 'homework',
    ];
    const keepForUpdate = rawInput.action === 'update_override'
      ? ['days', 'blocked_window', 'suppress_item_ids', 'inject_items']
      : (rawInput.action === 'pt_update_latest' ? ['movements', 'feeling', 'homework'] : []);
    const input = stripUnusedEmpty(rawInput, allPlanKeys, keepForUpdate);
    checkArgs(input, allPlanKeys, ['action']);
    const action = input.action;
    if (!WATCHOUT_PLAN_ACTIONS.includes(action)) woFail('invalid_watchout_plan_action');
    const t = now(), nowIso = woIsoLocal(t), today = watchoutDayOf(t);
    if (input.date !== undefined && !watchoutValidDate(input.date)) woFail('invalid_watchout_date');
    const date = input.date ?? today;

    if (action === 'get') {
      checkArgs(input, ['action', 'date', 'include_expired'], ['action']);
      if (input.include_expired !== undefined && typeof input.include_expired !== 'boolean') woFail('invalid_request');
      const includeExpired = input.include_expired ?? true;
      const plan = woLoadPlan(root, true);
      const ovDoc = woLoadOverrides(root);
      const activeOverrides = woFilterActiveOverrides(ovDoc.items, date).map(woProjectOverride);
      const allOverrides = (includeExpired ? ovDoc.items : ovDoc.items.filter(ov => ov.end_date >= date)).map(woProjectOverride);
      const ptSummary = woProjectPtSummary(woLoadPtLedger(root));
      return {
        action: 'get',
        date,
        plan_available: plan.available,
        plan_markdown: plan.markdown,
        active_overrides: activeOverrides,
        all_overrides: allOverrides,
        pt_summary: ptSummary,
      };
    }

    if (action === 'update_plan') {
      checkArgs(input, ['action', 'plan_mode', 'section_heading', 'content'], ['action', 'content']);
      if (typeof input.content !== 'string' || input.content.includes('\0') || !input.content.trim()) {
        woFail('invalid_watchout_plan_content');
      }
      const rawContent = input.content.replace(/\r\n/g, '\n');
      if ([...rawContent].length > WATCHOUT_LIMITS.planChars) woFail('watchout_plan_too_large');
      const sectionHeading = input.section_heading !== undefined ? woCleanText(input.section_heading, 1, 160, 'invalid_watchout_section_heading') : null;
      const planMode = input.plan_mode ?? (sectionHeading ? 'replace_section' : 'replace_all');
      if (!WATCHOUT_PLAN_MODES.includes(planMode)) woFail('invalid_watchout_plan_mode');
      const existing = woReadText(root, ['plan.md'], WATCHOUT_LIMITS.planBytes);
      let nextMarkdown;
      if (planMode === 'replace_section') {
        if (!sectionHeading) woFail('invalid_watchout_section_heading');
        if (existing === null) woFail('watchout_plan_section_not_found');
        nextMarkdown = woReplaceMarkdownSection(existing, sectionHeading, rawContent);
      } else if (planMode === 'append') {
        const trimmedExisting = (existing ?? '').replace(/\r\n/g, '\n').trimEnd();
        nextMarkdown = (trimmedExisting ? trimmedExisting + '\n\n' : '') + rawContent.trim() + '\n';
      } else {
        nextMarkdown = rawContent.trim() + '\n';
      }
      if ([...nextMarkdown.trim()].length > WATCHOUT_LIMITS.planChars || Buffer.byteLength(nextMarkdown) > WATCHOUT_LIMITS.planBytes) {
        woFail('watchout_plan_too_large');
      }
      woPushPlanHistory(root, existing, `update_plan:${planMode}${sectionHeading ? ':' + sectionHeading : ''}`, nowIso);
      woWriteAtomic(root, ['plan.md'], nextMarkdown);
      const cleanOut = nextMarkdown.trim();
      return {
        action: 'update_plan',
        plan_mode: planMode,
        section_heading: sectionHeading,
        plan_available: true,
        chars: [...cleanOut].length,
        plan_markdown: cleanOut,
        recorded: true,
      };
    }

    if (action === 'undo_plan') {
      checkArgs(input, ['action'], ['action']);
      const hist = woLoadPlanHistory(root);
      if (!hist.history.length) woFail('watchout_nothing_to_undo');
      const snap = hist.history.pop();
      hist.updated_at = nowIso;
      if (snap.markdown === null) woRemoveFile(root, ['plan.md']);
      else woWriteAtomic(root, ['plan.md'], snap.markdown);
      woSavePlanHistory(root, hist);
      return {
        action: 'undo_plan',
        undone: snap.summary ?? '上一次计划修改',
        plan_available: snap.markdown !== null,
        plan_markdown: snap.markdown !== null ? snap.markdown.replace(/\r\n/g, '\n').trim() : null,
        recorded: true,
      };
    }

    if (action === 'upsert_outline_item') {
      checkArgs(input, ['action', 'outline_item', 'date'], ['action', 'outline_item']);
      if (!woObject(input.outline_item)) woFail('invalid_watchout_outline_item');
      const allowedItemKeys = [
        'id', 'kind', 'title', 'tier', 'max_level', 'time', 'window_end', 'days',
        'category', 'sub_items', 'notes', 'enabled', 'progression_key', 'absence_check',
      ];
      if (Object.keys(input.outline_item).some(k => !allowedItemKeys.includes(k))) woFail('invalid_watchout_outline_item');
      const cleanItem = {};
      for (const [k, v] of Object.entries(input.outline_item)) {
        if (v === undefined) continue;
        if (v === '' && !['time', 'window_end', 'notes', 'progression_key', 'absence_check'].includes(k)) continue;
        cleanItem[k] = v;
      }
      if (typeof cleanItem.id !== 'string' || !WATCHOUT_ID_RE.test(cleanItem.id)) woFail('invalid_watchout_id');
      woCleanText(cleanItem.title, 1, 160, 'invalid_watchout_outline_item');
      const {previousRaw, raw} = woLoadRawOutlineForEdit(root, nowIso);
      const listKey = Array.isArray(raw.nodes) ? 'nodes' : (Array.isArray(raw.items) ? 'items' : 'nodes');
      if (!Array.isArray(raw[listKey])) raw[listKey] = [];
      const list = raw[listKey];
      const idx = list.findIndex(entry => woObject(entry) && entry.id === cleanItem.id);
      const prevEntry = idx >= 0 ? list[idx] : {};
      const merged = {...prevEntry};
      for (const [k, v] of Object.entries(cleanItem)) {
        if (k === 'time') {
          delete merged.at;
          if (merged.window) delete merged.window;
          merged.time = v === '' || v === null ? null : v;
        } else if (k === 'window_end') {
          if (Array.isArray(merged.window)) {
            if (merged.time === undefined && merged.at === undefined) merged.time = merged.window[0];
            delete merged.window;
          } else if (woObject(merged.window)) {
            if (merged.time === undefined && merged.at === undefined) merged.time = merged.window.start ?? null;
            delete merged.window;
          }
          merged.window_end = v === '' || v === null ? null : v;
        } else if (k === 'notes' || k === 'progression_key' || k === 'absence_check') {
          merged[k] = v === '' || v === null ? null : v;
        } else if (k === 'days') {
          merged.days = Array.isArray(v) && v.length === 0 ? null : v;
        } else {
          merged[k] = v;
        }
      }
      if (idx >= 0) list[idx] = merged;
      else list.push(merged);
      raw.updated_at = nowIso;
      const normalized = woNormalizeOutline(raw);
      woPushOutlineHistory(root, previousRaw, `upsert_outline_item:${cleanItem.id}:${cleanItem.title}`, nowIso);
      woWriteAtomic(root, ['outline.json'], JSON.stringify(raw, null, 2) + '\n');
      const state = woLoadState(root);
      const day = woLoadDay(root, date);
      const projected = woProjectOutline(normalized, day, {date, today, nowMs: t, state}).find(i => i.id === cleanItem.id) ?? null;
      return {
        action: 'upsert_outline_item',
        item: projected,
        outline_items_count: normalized.items.length,
        recorded: true,
      };
    }

    if (action === 'remove_outline_item') {
      checkArgs(input, ['action', 'id'], ['action', 'id']);
      if (typeof input.id !== 'string' || !WATCHOUT_ID_RE.test(input.id)) woFail('invalid_watchout_id');
      const {existed, previousRaw, raw} = woLoadRawOutlineForEdit(root, nowIso);
      if (!existed) woFail('watchout_outline_item_not_found');
      const listKey = Array.isArray(raw.nodes) ? 'nodes' : (Array.isArray(raw.items) ? 'items' : null);
      let removedTitle = null;
      let removed = false;
      if (listKey) {
        const idx = raw[listKey].findIndex(entry => woObject(entry) && entry.id === input.id);
        if (idx >= 0) {
          removedTitle = raw[listKey][idx].title ?? raw[listKey][idx].label ?? raw[listKey][idx].name ?? input.id;
          raw[listKey].splice(idx, 1);
          removed = true;
        }
      }
      if (!removed && Array.isArray(raw.rules)) {
        const idx = raw.rules.findIndex(entry => woObject(entry) && entry.id === input.id);
        if (idx >= 0) {
          removedTitle = raw.rules[idx].title ?? raw.rules[idx].trigger ?? input.id;
          raw.rules.splice(idx, 1);
          removed = true;
        }
      }
      if (!removed) woFail('watchout_outline_item_not_found');
      raw.updated_at = nowIso;
      const normalized = woNormalizeOutline(raw);
      woPushOutlineHistory(root, previousRaw, `remove_outline_item:${input.id}:${removedTitle}`, nowIso);
      woWriteAtomic(root, ['outline.json'], JSON.stringify(raw, null, 2) + '\n');
      return {
        action: 'remove_outline_item',
        id: input.id,
        removed_title: removedTitle,
        outline_items_count: normalized.items.length,
        recorded: true,
      };
    }

    if (action === 'update_anchors') {
      checkArgs(input, ['action', 'wake_weekday', 'wake_weekend', 'noon_weekday', 'bed_fixed', 'date'], ['action']);
      if (input.wake_weekday === undefined && input.wake_weekend === undefined
        && input.noon_weekday === undefined && input.bed_fixed === undefined) {
        woFail('invalid_request');
      }
      for (const k of ['wake_weekday', 'wake_weekend', 'noon_weekday', 'bed_fixed']) {
        if (input[k] !== undefined && !woValidTime(input[k])) woFail('invalid_watchout_time');
      }
      const {previousRaw, raw} = woLoadRawOutlineForEdit(root, nowIso);
      if (!woObject(raw.anchors)) raw.anchors = {};
      if (input.wake_weekday !== undefined || input.wake_weekend !== undefined) {
        const prevW = woObject(raw.anchors.W) ? raw.anchors.W : {};
        const prevFb = woObject(prevW.fallback) ? prevW.fallback : {};
        raw.anchors.W = {
          fallback: {
            weekday: input.wake_weekday ?? prevFb.weekday ?? '08:00',
            weekend: input.wake_weekend ?? prevFb.weekend ?? '09:30',
          },
        };
      }
      if (input.noon_weekday !== undefined) {
        const prevN = woObject(raw.anchors.N) ? raw.anchors.N : {};
        raw.anchors.N = {
          weekday: input.noon_weekday,
          weekend: prevN.weekend ?? 'W+4h',
        };
      }
      if (input.bed_fixed !== undefined) {
        raw.anchors.B = {fixed: input.bed_fixed};
      }
      raw.updated_at = nowIso;
      const normalized = woNormalizeOutline(raw);
      woPushOutlineHistory(root, previousRaw, 'update_anchors', nowIso);
      woWriteAtomic(root, ['outline.json'], JSON.stringify(raw, null, 2) + '\n');
      return {
        action: 'update_anchors',
        anchors: woResolveAnchors(normalized, {wake_at: null}, date),
        recorded: true,
      };
    }

    if (action === 'undo_outline') {
      checkArgs(input, ['action'], ['action']);
      const hist = woLoadOutlineHistory(root);
      if (!hist.history.length) woFail('watchout_nothing_to_undo');
      const snap = hist.history.pop();
      hist.updated_at = nowIso;
      if (snap.outline === null) woRemoveFile(root, ['outline.json']);
      else woWriteAtomic(root, ['outline.json'], JSON.stringify(snap.outline, null, 2) + '\n');
      woSaveOutlineHistory(root, hist);
      return {action: 'undo_outline', undone: snap.summary ?? '上一次大纲修改', recorded: true};
    }

    if (action === 'list_overrides') {
      checkArgs(input, ['action', 'date', 'include_expired'], ['action']);
      if (input.include_expired !== undefined && typeof input.include_expired !== 'boolean') woFail('invalid_request');
      const includeExpired = input.include_expired ?? true;
      const ovDoc = woLoadOverrides(root);
      const activeOverrides = woFilterActiveOverrides(ovDoc.items, date).map(woProjectOverride);
      const allOverrides = (includeExpired ? ovDoc.items : ovDoc.items.filter(ov => ov.end_date >= date)).map(woProjectOverride);
      return {
        action: 'list_overrides',
        date,
        active_overrides: activeOverrides,
        all_overrides: allOverrides,
        total: allOverrides.length,
      };
    }

    if (action === 'add_override') {
      checkArgs(input, ['action', 'title', 'start_date', 'end_date', 'days', 'blocked_window', 'suppress_item_ids', 'inject_items', 'enabled'], ['action', 'title']);
      const ovDoc = woLoadOverrides(root);
      if (ovDoc.items.length >= WATCHOUT_LIMITS.overrides) woFail('watchout_overrides_full');
      const title = woCleanText(input.title, 1, 120, 'invalid_watchout_override');
      const startDate = input.start_date ?? today;
      if (!watchoutValidDate(startDate)) woFail('invalid_watchout_override_dates');
      const endDate = input.end_date ?? startDate;
      if (!watchoutValidDate(endDate) || endDate < startDate) woFail('invalid_watchout_override_dates');
      let days = null;
      if (Array.isArray(input.days) && input.days.length > 0) {
        try { days = woNormalizeDays(input.days); } catch { woFail('invalid_watchout_override'); }
      } else if (input.days !== undefined && !Array.isArray(input.days)) {
        woFail('invalid_watchout_override');
      }
      const blockedWindow = woNormalizeBlockedWindow(input.blocked_window);
      const suppressItemIds = woNormalizeSuppressIds(input.suppress_item_ids);
      const injectItems = woNormalizeInjectItems(input.inject_items);
      const enabled = input.enabled ?? true;
      if (typeof enabled !== 'boolean') woFail('invalid_request');
      let id;
      do { id = 'ov_' + woCrypto.randomBytes(6).toString('hex'); } while (ovDoc.items.some(ov => ov.id === id));
      const ov = {
        id,
        title,
        start_date: startDate,
        end_date: endDate,
        days,
        blocked_window: blockedWindow,
        suppress_item_ids: suppressItemIds,
        inject_items: injectItems,
        enabled,
        created_at: nowIso,
        updated_at: nowIso,
      };
      woPushOverridesHistory(ovDoc, `add_override:${id}:${title}`, nowIso);
      ovDoc.items.push(ov);
      ovDoc.updated_at = nowIso;
      woSaveOverrides(root, ovDoc);
      return {action: 'add_override', override: woProjectOverride(ov), recorded: true};
    }

    if (action === 'update_override') {
      checkArgs(input, ['action', 'id', 'title', 'start_date', 'end_date', 'days', 'blocked_window', 'suppress_item_ids', 'inject_items', 'enabled'], ['action', 'id']);
      if (typeof input.id !== 'string' || !WATCHOUT_OVERRIDE_ID_RE.test(input.id)) woFail('invalid_watchout_override_id');
      const patchKeys = ['title', 'start_date', 'end_date', 'days', 'blocked_window', 'suppress_item_ids', 'inject_items', 'enabled'];
      if (!patchKeys.some(k => input[k] !== undefined)) woFail('invalid_request');
      const ovDoc = woLoadOverrides(root);
      const ov = ovDoc.items.find(item => item.id === input.id);
      if (!ov) woFail('watchout_override_not_found');
      const nextTitle = input.title !== undefined ? woCleanText(input.title, 1, 120, 'invalid_watchout_override') : ov.title;
      const nextStart = input.start_date !== undefined ? input.start_date : ov.start_date;
      const nextEnd = input.end_date !== undefined ? input.end_date : ov.end_date;
      if (!watchoutValidDate(nextStart) || !watchoutValidDate(nextEnd) || nextEnd < nextStart) {
        woFail('invalid_watchout_override_dates');
      }
      let nextDays = ov.days;
      if (input.days !== undefined) {
        if (input.days === null || (Array.isArray(input.days) && input.days.length === 0)) nextDays = null;
        else {
          try { nextDays = woNormalizeDays(input.days); } catch { woFail('invalid_watchout_override'); }
        }
      }
      const nextBlocked = input.blocked_window !== undefined ? woNormalizeBlockedWindow(input.blocked_window) : ov.blocked_window;
      const nextSuppress = input.suppress_item_ids !== undefined ? woNormalizeSuppressIds(input.suppress_item_ids) : ov.suppress_item_ids;
      const nextInject = input.inject_items !== undefined ? woNormalizeInjectItems(input.inject_items) : ov.inject_items;
      if (input.enabled !== undefined && typeof input.enabled !== 'boolean') woFail('invalid_request');
      const nextEnabled = input.enabled ?? ov.enabled;
      woPushOverridesHistory(ovDoc, `update_override:${ov.id}:${ov.title}`, nowIso);
      ov.title = nextTitle;
      ov.start_date = nextStart;
      ov.end_date = nextEnd;
      ov.days = nextDays;
      ov.blocked_window = nextBlocked;
      ov.suppress_item_ids = nextSuppress;
      ov.inject_items = nextInject;
      ov.enabled = nextEnabled;
      ov.updated_at = nowIso;
      ovDoc.updated_at = nowIso;
      woSaveOverrides(root, ovDoc);
      return {action: 'update_override', override: woProjectOverride(ov), recorded: true};
    }

    if (action === 'remove_override') {
      checkArgs(input, ['action', 'id'], ['action', 'id']);
      if (typeof input.id !== 'string' || !WATCHOUT_OVERRIDE_ID_RE.test(input.id)) woFail('invalid_watchout_override_id');
      const ovDoc = woLoadOverrides(root);
      const idx = ovDoc.items.findIndex(item => item.id === input.id);
      if (idx < 0) woFail('watchout_override_not_found');
      woPushOverridesHistory(ovDoc, `remove_override:${ovDoc.items[idx].id}:${ovDoc.items[idx].title}`, nowIso);
      const [removed] = ovDoc.items.splice(idx, 1);
      ovDoc.updated_at = nowIso;
      woSaveOverrides(root, ovDoc);
      return {action: 'remove_override', removed: woProjectOverride(removed), recorded: true};
    }

    if (action === 'swap_today') {
      checkArgs(input, ['action', 'date', 'title', 'skip_item_ids', 'skip_query', 'add_item'], ['action']);
      const hasSkipIds = Array.isArray(input.skip_item_ids) && input.skip_item_ids.length > 0;
      const hasSkipQuery = input.skip_query !== undefined;
      const hasAddItem = input.add_item !== undefined;
      if (!hasSkipIds && !hasSkipQuery && !hasAddItem) woFail('invalid_request');
      const outline = woLoadOutline(root);
      const state = woLoadState(root);
      const day = woLoadDay(root, date);
      const ovDoc = woLoadOverrides(root);
      const projected = woProjectOutline(outline, day, {date, today, nowMs: t, state, overrides: ovDoc.items});
      const toSkip = [];
      if (hasSkipIds) {
        const ids = woNormalizeSuppressIds(input.skip_item_ids);
        for (const id of ids) {
          const found = projected.find(i => i.id === id);
          if (!found) woFail('watchout_item_not_found');
          if (!toSkip.some(x => x.id === found.id)) toSkip.push(found);
        }
      }
      if (hasSkipQuery) {
        const needle = woCleanText(input.skip_query, 1, 160, 'invalid_watchout_query').toLowerCase();
        const matches = projected.filter(i => i.title.toLowerCase().includes(needle));
        if (matches.length === 0) woFail('watchout_item_not_found');
        const activeMatches = matches.filter(i => i.status !== 'done' && i.status !== 'skipped');
        const chosen = activeMatches.length > 0 ? activeMatches : matches;
        for (const item of chosen) {
          if (!toSkip.some(x => x.id === item.id)) toSkip.push(item);
        }
      }
      const skippedItems = [];
      if (toSkip.length > 0) {
        woPushDayHistory(day, `swap_today:skip:${toSkip.map(i => i.id).join(',')}`, nowIso);
        for (const item of toSkip) {
          const prev = day.outline_status[item.id];
          day.outline_status[item.id] = {
            status: 'skipped',
            updated_at: nowIso,
            snooze_until: null,
            note: prev?.note ?? '今日临时调整跳过',
          };
          skippedItems.push({id: item.id, title: item.title, status: 'skipped'});
        }
        woSaveDay(root, day);
      }
      let createdOverride = null;
      let addedItem = null;
      if (hasAddItem) {
        if (ovDoc.items.length >= WATCHOUT_LIMITS.overrides) woFail('watchout_overrides_full');
        addedItem = woNormalizeInjectItem(input.add_item);
        const ovTitle = input.title !== undefined
          ? woCleanText(input.title, 1, 120, 'invalid_watchout_override')
          : `今日临时调整：${woClip(addedItem.title, 40)}`;
        let id;
        do { id = 'ov_' + woCrypto.randomBytes(6).toString('hex'); } while (ovDoc.items.some(ov => ov.id === id));
        const ov = {
          id,
          title: ovTitle,
          start_date: date,
          end_date: date,
          days: null,
          blocked_window: null,
          suppress_item_ids: [],
          inject_items: [addedItem],
          enabled: true,
          created_at: nowIso,
          updated_at: nowIso,
        };
        woPushOverridesHistory(ovDoc, `swap_today:${id}:${addedItem.title}`, nowIso);
        ovDoc.items.push(ov);
        ovDoc.updated_at = nowIso;
        woSaveOverrides(root, ovDoc);
        createdOverride = woProjectOverride(ov);
      }
      return {
        action: 'swap_today',
        date,
        skipped_items: skippedItems,
        added_item: addedItem,
        override: createdOverride,
        recorded: true,
      };
    }

    if (action === 'undo_override') {
      checkArgs(input, ['action'], ['action']);
      const ovDoc = woLoadOverrides(root);
      if (!ovDoc.history.length) woFail('watchout_nothing_to_undo');
      const snap = ovDoc.history.pop();
      ovDoc.items = snap.items;
      ovDoc.updated_at = nowIso;
      woSaveOverrides(root, ovDoc);
      return {action: 'undo_override', undone: snap.summary ?? '上一次排程覆写', total: ovDoc.items.length, recorded: true};
    }

    if (action === 'pt_list') {
      checkArgs(input, ['action'], ['action']);
      const doc = woLoadPtLedger(root);
      return {action: 'pt_list', pt_summary: woProjectPtSummary(doc), sessions: doc.sessions.map(s => ({...s}))};
    }

    if (action === 'pt_undo') {
      checkArgs(input, ['action'], ['action']);
      const doc = woLoadPtLedger(root);
      if (!doc.history.length) woFail('watchout_nothing_to_undo');
      const snap = doc.history.pop();
      doc.configured = Boolean(snap.configured);
      doc.config = snap.config;
      doc.sessions = snap.sessions;
      doc.updated_at = nowIso;
      woSavePtLedger(root, doc);
      return {action: 'pt_undo', undone: snap.summary ?? '上一次私教记录变更', pt_summary: woProjectPtSummary(doc), recorded: true};
    }

    if (action === 'pt_configure') {
      checkArgs(input, ['action', 'package_name', 'total_sessions', 'total_cost_cny', 'cycle_note'], ['action']);
      if (input.package_name === undefined && input.total_sessions === undefined
        && input.total_cost_cny === undefined && input.cycle_note === undefined) {
        woFail('invalid_request');
      }
      const doc = woLoadPtLedger(root);
      const nextCfg = {...doc.config};
      if (input.package_name !== undefined) nextCfg.package_name = woCleanText(input.package_name, 1, 80, 'invalid_watchout_pt_config');
      if (input.total_sessions !== undefined) {
        if (!Number.isSafeInteger(input.total_sessions) || input.total_sessions < 1 || input.total_sessions > 200) {
          woFail('invalid_watchout_pt_config');
        }
        nextCfg.total_sessions = input.total_sessions;
      }
      if (input.total_cost_cny !== undefined) {
        if (typeof input.total_cost_cny !== 'number' || !Number.isFinite(input.total_cost_cny) || input.total_cost_cny < 0 || input.total_cost_cny > 1000000) {
          woFail('invalid_watchout_pt_config');
        }
        nextCfg.total_cost_cny = woRound2(input.total_cost_cny);
      }
      if (input.cycle_note !== undefined) {
        nextCfg.cycle_note = woOptionalText(input.cycle_note, 160, 'invalid_watchout_pt_config') ?? '';
      }
      woPushPtHistory(doc, 'pt_configure', nowIso);
      doc.config = nextCfg;
      doc.configured = true;
      doc.updated_at = nowIso;
      woSavePtLedger(root, doc);
      return {action: 'pt_configure', pt_summary: woProjectPtSummary(doc), recorded: true};
    }

    if (action === 'pt_log') {
      checkArgs(input, ['action', 'date', 'session_number', 'session_type', 'coach_focus', 'movements', 'feeling', 'pain_score', 'homework'], ['action', 'coach_focus']);
      const doc = woLoadPtLedger(root);
      if (doc.sessions.length >= WATCHOUT_LIMITS.ptSessions) woFail('watchout_pt_full');
      const coachFocus = woCleanText(input.coach_focus, 1, 300, 'invalid_watchout_pt_session');
      const sessionType = input.session_type ?? 'rehab_correction';
      if (!WATCHOUT_PT_TYPES.includes(sessionType)) woFail('invalid_watchout_pt_session');
      const sessionNumber = input.session_number ?? (doc.sessions.length + 1);
      if (!Number.isSafeInteger(sessionNumber) || sessionNumber < 1 || sessionNumber > 200) woFail('invalid_watchout_pt_session');
      const movements = woOptionalText(input.movements, 600, 'invalid_watchout_pt_session') ?? null;
      const feeling = woOptionalText(input.feeling, 600, 'invalid_watchout_pt_session') ?? null;
      let painScore = null;
      if (input.pain_score !== undefined) {
        if (typeof input.pain_score !== 'number' || !Number.isFinite(input.pain_score) || input.pain_score < 0 || input.pain_score > 10) {
          woFail('invalid_watchout_pt_session');
        }
        painScore = woRound1(input.pain_score);
      }
      const homework = woOptionalText(input.homework, 400, 'invalid_watchout_pt_session') ?? null;
      let id;
      do { id = 'pt_' + woCrypto.randomBytes(6).toString('hex'); } while (doc.sessions.some(s => s.id === id));
      const session = {
        id,
        date,
        session_number: sessionNumber,
        session_type: sessionType,
        coach_focus: coachFocus,
        movements,
        feeling,
        pain_score: painScore,
        homework,
        recorded_at: nowIso,
      };
      woPushPtHistory(doc, `pt_log:#${sessionNumber}:${sessionType}`, nowIso);
      doc.sessions.push(session);
      doc.configured = true;
      doc.updated_at = nowIso;
      woSavePtLedger(root, doc);
      const ptSummary = woProjectPtSummary(doc);
      return {
        action: 'pt_log',
        session: {...session},
        pt_summary: ptSummary,
        diary_markdown: woFormatPtDiaryMarkdown(session, doc.config.total_sessions),
        recorded: true,
      };
    }

    if (action === 'pt_update_latest') {
      checkArgs(input, ['action', 'date', 'session_number', 'session_type', 'coach_focus', 'movements', 'feeling', 'pain_score', 'homework'], ['action']);
      const patchKeys = ['date', 'session_number', 'session_type', 'coach_focus', 'movements', 'feeling', 'pain_score', 'homework'];
      if (!patchKeys.some(k => input[k] !== undefined)) woFail('invalid_request');
      const doc = woLoadPtLedger(root);
      if (!doc.sessions.length) woFail('watchout_pt_not_found');
      const session = doc.sessions.at(-1);
      const nextDate = input.date !== undefined ? input.date : session.date;
      if (!watchoutValidDate(nextDate)) woFail('invalid_watchout_date');
      let nextNum = session.session_number;
      if (input.session_number !== undefined) {
        if (!Number.isSafeInteger(input.session_number) || input.session_number < 1 || input.session_number > 200) {
          woFail('invalid_watchout_pt_session');
        }
        nextNum = input.session_number;
      }
      const nextType = input.session_type ?? session.session_type;
      if (!WATCHOUT_PT_TYPES.includes(nextType)) woFail('invalid_watchout_pt_session');
      const nextFocus = input.coach_focus !== undefined ? woCleanText(input.coach_focus, 1, 300, 'invalid_watchout_pt_session') : session.coach_focus;
      const nextMovements = input.movements !== undefined
        ? (input.movements === '' ? null : woOptionalText(input.movements, 600, 'invalid_watchout_pt_session'))
        : session.movements;
      const nextFeeling = input.feeling !== undefined
        ? (input.feeling === '' ? null : woOptionalText(input.feeling, 600, 'invalid_watchout_pt_session'))
        : session.feeling;
      let nextPain = session.pain_score;
      if (input.pain_score !== undefined) {
        if (typeof input.pain_score !== 'number' || !Number.isFinite(input.pain_score) || input.pain_score < 0 || input.pain_score > 10) {
          woFail('invalid_watchout_pt_session');
        }
        nextPain = woRound1(input.pain_score);
      }
      const nextHomework = input.homework !== undefined
        ? (input.homework === '' ? null : woOptionalText(input.homework, 400, 'invalid_watchout_pt_session'))
        : session.homework;
      woPushPtHistory(doc, `pt_update_latest:${session.id}`, nowIso);
      session.date = nextDate;
      session.session_number = nextNum;
      session.session_type = nextType;
      session.coach_focus = nextFocus;
      session.movements = nextMovements;
      session.feeling = nextFeeling;
      session.pain_score = nextPain;
      session.homework = nextHomework;
      doc.updated_at = nowIso;
      woSavePtLedger(root, doc);
      const ptSummary = woProjectPtSummary(doc);
      return {
        action: 'pt_update_latest',
        session: {...session},
        pt_summary: ptSummary,
        diary_markdown: woFormatPtDiaryMarkdown(session, doc.config.total_sessions),
        recorded: true,
      };
    }

    // action === 'pt_delete'
    checkArgs(input, ['action', 'id'], ['action', 'id']);
    if (typeof input.id !== 'string' || !WATCHOUT_PT_ID_RE.test(input.id)) woFail('invalid_watchout_pt_id');
    const doc = woLoadPtLedger(root);
    const idx = doc.sessions.findIndex(s => s.id === input.id);
    if (idx < 0) woFail('watchout_pt_not_found');
    woPushPtHistory(doc, `pt_delete:${doc.sessions[idx].id}`, nowIso);
    const [removed] = doc.sessions.splice(idx, 1);
    doc.updated_at = nowIso;
    woSavePtLedger(root, doc);
    return {action: 'pt_delete', removed: {...removed}, pt_summary: woProjectPtSummary(doc), recorded: true};
  }

  function weightTrend(rawInput = {}) {
    const input = stripUnusedEmpty(rawInput, ['days', 'date']);
    checkArgs(input, ['days', 'date']);
    const t = now(), today = watchoutDayOf(t);
    if (input.date !== undefined && !watchoutValidDate(input.date)) woFail('invalid_weight_date');
    const days = input.days ?? 30;
    if (!Number.isSafeInteger(days) || days < 1 || days > 365) woFail('invalid_weight_days');
    const targetDate = input.date ?? today;
    const doc = woLoadWeight(root);
    return woBuildWeightTrend(doc, targetDate, days);
  }

  function weightLog(rawInput = {}) {
    if (!woObject(rawInput)) woFail('invalid_request');
    const allWeightKeys = ['action', 'weight_kg', 'date', 'timing', 'body_fat_pct', 'note', 'id', 'days'];
    const keepForUpdate = rawInput.action === 'update_latest' ? ['note'] : [];
    const input = stripUnusedEmpty(rawInput, allWeightKeys, keepForUpdate);
    checkArgs(input, allWeightKeys);
    const action = input.action ?? 'log';
    if (!WATCHOUT_WEIGHT_ACTIONS.includes(action)) woFail('invalid_weight_action');
    const t = now(), nowIso = woIsoLocal(t), today = watchoutDayOf(t);
    if (input.date !== undefined && !watchoutValidDate(input.date)) woFail('invalid_weight_date');
    const date = input.date ?? today;
    const doc = woLoadWeight(root);

    if (action === 'list') {
      checkArgs(input, ['action', 'date', 'days']);
      const days = input.days ?? 30;
      if (!Number.isSafeInteger(days) || days < 1 || days > 365) woFail('invalid_weight_days');
      return {action: 'list', ...woBuildWeightTrend(doc, date, days)};
    }

    if (action === 'undo_last') {
      checkArgs(input, ['action']);
      if (!doc.history.length) woFail('weight_nothing_to_undo');
      const snap = doc.history.pop();
      doc.entries = snap.entries;
      doc.updated_at = nowIso;
      woSaveWeight(root, doc);
      return {action: 'undo_last', undone: snap.summary ?? '上一条体重变更', summary: woBuildWeightSummary(doc, today), recorded: true};
    }

    const validateWeightKg = val => {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 20 || val > 300) woFail('invalid_weight_kg');
      return woRound2(val);
    };
    const validateBodyFat = val => {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 3 || val > 70) woFail('invalid_body_fat_pct');
      return woRound1(val);
    };
    const findLatestIdx = filterDate => {
      if (filterDate === undefined) return doc.entries.length - 1;
      for (let i = doc.entries.length - 1; i >= 0; i--) {
        if (doc.entries[i].date === filterDate) return i;
      }
      return -1;
    };

    if (action === 'log') {
      checkArgs(input, ['action', 'weight_kg', 'date', 'timing', 'body_fat_pct', 'note'], ['weight_kg']);
      if (doc.entries.length >= WATCHOUT_LIMITS.weightEntries) woFail('weight_ledger_full');
      const weightKg = validateWeightKg(input.weight_kg);
      const timing = input.timing ?? 'morning';
      if (!WATCHOUT_WEIGHT_TIMINGS.includes(timing)) woFail('invalid_weight_timing');
      const bodyFatPct = input.body_fat_pct !== undefined ? validateBodyFat(input.body_fat_pct) : null;
      const note = woOptionalText(input.note, 160, 'invalid_weight_note') ?? null;
      let id;
      do { id = 'wt_' + woCrypto.randomBytes(6).toString('hex'); } while (doc.entries.some(e => e.id === id));
      const entry = {
        id,
        date,
        recorded_at: nowIso,
        weight_kg: weightKg,
        timing,
        body_fat_pct: bodyFatPct,
        note,
      };
      woPushWeightHistory(doc, `log:${date}:${weightKg}`, nowIso);
      doc.entries.push(entry);
      doc.updated_at = nowIso;
      woSaveWeight(root, doc);
      return {action: 'log', entry: {...entry}, summary: woBuildWeightSummary(doc, today), recorded: true};
    }

    if (action === 'update_latest') {
      checkArgs(input, ['action', 'weight_kg', 'date', 'timing', 'body_fat_pct', 'note']);
      if (input.weight_kg === undefined && input.timing === undefined && input.body_fat_pct === undefined && input.note === undefined) {
        woFail('invalid_request');
      }
      const idx = findLatestIdx(input.date);
      if (idx < 0) woFail('weight_entry_not_found');
      const entry = doc.entries[idx];
      const nextKg = input.weight_kg !== undefined ? validateWeightKg(input.weight_kg) : entry.weight_kg;
      const nextTiming = input.timing ?? entry.timing;
      if (!WATCHOUT_WEIGHT_TIMINGS.includes(nextTiming)) woFail('invalid_weight_timing');
      const nextBodyFat = input.body_fat_pct !== undefined ? validateBodyFat(input.body_fat_pct) : entry.body_fat_pct;
      const nextNote = input.note !== undefined
        ? (input.note === '' ? null : woOptionalText(input.note, 160, 'invalid_weight_note'))
        : entry.note;
      woPushWeightHistory(doc, `update_latest:${entry.id}:${entry.weight_kg}->${nextKg}`, nowIso);
      entry.weight_kg = nextKg;
      entry.timing = nextTiming;
      entry.body_fat_pct = nextBodyFat;
      entry.note = nextNote;
      doc.updated_at = nowIso;
      woSaveWeight(root, doc);
      return {action: 'update_latest', entry: {...entry}, summary: woBuildWeightSummary(doc, today), recorded: true};
    }

    if (action === 'void_latest') {
      checkArgs(input, ['action', 'date']);
      const idx = findLatestIdx(input.date);
      if (idx < 0) woFail('weight_entry_not_found');
      woPushWeightHistory(doc, `void_latest:${doc.entries[idx].id}:${doc.entries[idx].weight_kg}`, nowIso);
      const [removed] = doc.entries.splice(idx, 1);
      doc.updated_at = nowIso;
      woSaveWeight(root, doc);
      return {action: 'void_latest', entry: {...removed}, summary: woBuildWeightSummary(doc, today), recorded: true};
    }

    // action === 'delete'
    checkArgs(input, ['action', 'id'], ['id']);
    if (typeof input.id !== 'string' || !WATCHOUT_WEIGHT_ID_RE.test(input.id)) woFail('invalid_weight_id');
    const idx = doc.entries.findIndex(e => e.id === input.id);
    if (idx < 0) woFail('weight_entry_not_found');
    woPushWeightHistory(doc, `delete:${doc.entries[idx].id}:${doc.entries[idx].weight_kg}`, nowIso);
    const [removed] = doc.entries.splice(idx, 1);
    doc.updated_at = nowIso;
    woSaveWeight(root, doc);
    return {action: 'delete', entry: {...removed}, summary: woBuildWeightSummary(doc, today), recorded: true};
  }

  function contextBlock({frontend = null} = {}) {
    const t = now(), today = watchoutDayOf(t);
    const outline = woLoadOutline(root);
    const state = woLoadState(root);
    const day = woLoadDay(root, today);
    const mode = woProjectMode(day.mode, t);
    const overridesDoc = woLoadOverrides(root);
    const consumedBrief = woConsumeCallBrief(root, frontend, t);
    const dueOutline = woProjectOutline(outline, day, {date: today, today, nowMs: t, state, overrides: overridesDoc.items})
      .filter(i => i.due_state === 'due' || i.due_state === 'overdue')
      .sort((a, b) => WATCHOUT_TIER_RANK[a.tier] - WATCHOUT_TIER_RANK[b.tier] || (a.due_state === 'overdue' ? -1 : 1));
    const pendingItems = woProjectItems(day.items, t)
      .filter(i => i.status === 'pending')
      .sort((a, b) => WATCHOUT_TIER_RANK[a.tier] - WATCHOUT_TIER_RANK[b.tier]);
    const activeLessons = woLoadLessons(root).items.filter(ls => ls.enabled);
    const metricAlerts = woComputeWeeklyMetrics(root, outline, today, day).alerts;
    const weightSummary = woBuildWeightSummary(woLoadWeight(root), today);
    const workout = woLoadWorkout(root);
    const activeWorkout = workout && workout.date === today && workout.status === 'active' ? woProjectWorkout(workout) : null;

    const lines = [];
    if (consumedBrief) {
      const hint = consumedBrief.opening_hint ? `（提示：${woClip(consumedBrief.opening_hint, 36)}）` : '';
      lines.push(`本次通话目的：${woClip(consumedBrief.purpose, 110)}${hint}`);
    }
    if (mode.current !== 'normal') {
      const label = mode.current === 'quiet' ? '安静模式' : '睡眠模式';
      const untilText = mode.until ? `（至 ${mode.until.slice(11, 16)}）` : '';
      lines.push(`当前模式：${label}${untilText}`);
    }
    if (activeWorkout) {
      lines.push(`进行中训练：${woClip(activeWorkout.title, 18)} · ${woClip(activeWorkout.progress_summary, 48)}`);
    }
    if (metricAlerts.length) {
      const text = metricAlerts.slice(0, 2).map(a => woClip(a.summary, 42)).join('；')
        + (metricAlerts.length > 2 ? ` 等${metricAlerts.length}项` : '');
      lines.push('指标预警：' + woClip(text, 96));
    }
    if (dueOutline.length) {
      const text = dueOutline.slice(0, 4).map(i => `[${i.tier}${i.due_state === 'overdue' ? '逾时' : ''}]${i.time ? i.time + ' ' : ''}${woClip(i.title, 24)}`).join('；')
        + (dueOutline.length > 4 ? ` 等${dueOutline.length}项` : '');
      lines.push('到点主线：' + woClip(text, 110));
    }
    if (pendingItems.length) {
      const text = pendingItems.slice(0, 4).map(i => `${woClip(i.title, 24)}${i.trigger_event ? '(' + woClip(i.trigger_event, 12) + ')' : ''}`).join('；')
        + (pendingItems.length > 4 ? ` 等${pendingItems.length}项` : '');
      lines.push('待跟进：' + woClip(text, 90));
    }
    if (activeLessons.length) {
      const text = activeLessons.slice(0, 4).map(ls => `${woClip(ls.trigger, 16)}→${woClip(ls.advice, 22)}`).join('；')
        + (activeLessons.length > 4 ? ` 等${activeLessons.length}条` : '');
      lines.push('情境教训：' + woClip(text, 100));
    }
    if (weightSummary.latest_kg !== null) {
      const parts = [];
      if (weightSummary.delta_vs_prev_kg !== null) {
        parts.push(`较前${weightSummary.delta_vs_prev_kg >= 0 ? '+' : ''}${weightSummary.delta_vs_prev_kg}`);
      }
      if (weightSummary.avg_7d_kg !== null) parts.push(`7日均${weightSummary.avg_7d_kg}`);
      const weightLine = `体重：${weightSummary.latest_kg}kg` + (parts.length ? `（${parts.join('，')}）` : '');
      const used = lines.length ? [...lines.join('\n')].length + 1 : 0;
      if (used + [...weightLine].length <= WATCHOUT_LIMITS.contextChars) lines.push(weightLine);
    }
    if (!lines.length) lines.push('今日主线正常，暂无到点事项或待跟进。');

    return {
      date: today,
      mode: mode.current,
      ...(mode.current !== 'normal' ? {mode_until: mode.until, mode_note: mode.note} : {}),
      call_purpose: consumedBrief ? {
        id: consumedBrief.id,
        purpose: consumedBrief.purpose,
        checklist_ids: consumedBrief.checklist_ids,
        opening_hint: consumedBrief.opening_hint,
      } : null,
      due_outline: dueOutline.map(i => ({id: i.id, title: i.title, tier: i.tier, time: i.time, due_state: i.due_state})),
      pending_items: pendingItems.map(i => ({id: i.id, title: i.title, kind: i.kind, tier: i.tier, due_state: i.due_state, trigger_event: i.trigger_event, due_at: i.due_at})),
      metric_alerts: metricAlerts,
      lessons_index: activeLessons.map(ls => `${woClip(ls.trigger, 24)}→${woClip(ls.advice, 36)}`),
      active_workout: activeWorkout,
      summary: woCapBlock(lines.join('\n'), WATCHOUT_LIMITS.contextChars),
    };
  }

  function dueNudge() {
    const t = now(), today = watchoutDayOf(t);
    const day = woLoadDay(root, today);
    const mode = woProjectMode(day.mode, t);
    if (mode.current !== 'normal') return null;
    const outline = woLoadOutline(root);
    const state = woLoadState(root);
    const overridesDoc = woLoadOverrides(root);
    const dueAbOutline = woProjectOutline(outline, day, {date: today, today, nowMs: t, state, overrides: overridesDoc.items})
      .filter(i => (i.tier === 'A' || i.tier === 'B') && (i.due_state === 'due' || i.due_state === 'overdue'));
    const dueTemp = woProjectItems(day.items, t)
      .filter(i => i.status === 'pending' && (i.due_state === 'due' || i.due_state === 'overdue'));
    const candidates = [
      ...dueAbOutline.map(i => ({tier: i.tier, overdue: i.due_state === 'overdue', label: `${i.time ? i.time + ' ' : ''}${woClip(i.title, 26)}`})),
      ...dueTemp.map(i => ({tier: i.tier, overdue: i.due_state === 'overdue', label: woClip(i.title, 26)})),
    ].sort((a, b) => WATCHOUT_TIER_RANK[a.tier] - WATCHOUT_TIER_RANK[b.tier] || (a.overdue === b.overdue ? 0 : a.overdue ? -1 : 1));
    if (!candidates.length) return null;
    const top = candidates.slice(0, 2).map(c => `[${c.tier}${c.overdue ? '/逾时' : ''}]${c.label}`).join('；');
    const more = candidates.length > 2 ? ` 等${candidates.length}项` : '';
    return woClip(`到点事项请自然提醒用户：${top}${more}（完成后可用 watchout_item 打卡或推迟）。`, WATCHOUT_LIMITS.nudgeChars);
  }

  const wrap = fn => async input => { try { return fn(input); } catch (error) { throw mapError(error); } };
  const handlers = {
    watchout_today: wrap(input => watchoutToday(input, null)),
    watchout_item: wrap(watchoutItem),
    watchout_lesson: wrap(watchoutLesson),
    watchout_plan: wrap(watchoutPlan),
    weight_trend: wrap(weightTrend),
    weight_log: wrap(weightLog),
  };
  const tools = WATCHOUT_TOOLS.map(tool => ({...tool}));
  function forFrontend(frontend) {
    if (typeof frontend !== 'string' || !frontend) throw new Error('invalid_watchout_frontend');
    return {
      tools: WATCHOUT_TOOLS.map(tool => ({...tool})),
      handlers: {
        watchout_today: wrap(input => watchoutToday(input, frontend)),
        watchout_item: handlers.watchout_item,
        watchout_lesson: handlers.watchout_lesson,
        watchout_plan: handlers.watchout_plan,
        weight_trend: handlers.weight_trend,
        weight_log: handlers.weight_log,
      },
    };
  }
  function attach(frontendHandlers, frontendTools, {frontend} = {}) {
    const scoped = frontend ? forFrontend(frontend) : {tools: WATCHOUT_TOOLS.map(tool => ({...tool})), handlers};
    Object.assign(frontendHandlers, scoped.handlers);
    frontendTools.push(...scoped.tools);
    const origContext = frontendHandlers.i_context;
    if (typeof origContext === 'function') {
      frontendHandlers.i_context = async input => {
        const result = await origContext(input);
        if (!woObject(result)) return result;
        let block = null;
        try { block = contextBlock({frontend: frontend ?? null}); } catch { block = {error: 'watchout_unavailable'}; }
        return {...result, today_watchout: block};
      };
    }
    const origChatTurn = frontendHandlers.i_chat_turn;
    if (typeof origChatTurn === 'function') {
      frontendHandlers.i_chat_turn = async input => {
        const result = await origChatTurn(input);
        if ((input?.phase ?? 'start') !== 'start' || !woObject(result)) return result;
        let nudge = null;
        try { nudge = dueNudge(); } catch { nudge = null; }
        return nudge ? {...result, due_watchout: nudge} : result;
      };
    }
  }
  return {config, tools, handlers, forFrontend, contextBlock, dueNudge, attach};
}
