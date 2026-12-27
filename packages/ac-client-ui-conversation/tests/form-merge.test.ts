// ============================================================
// ac-client-ui-conversation/tests/form-merge.test.ts —— 表单作答回并（feed 数据层）
//
// show_form 的作答行（source durable-interaction + payload.interactionId + 三态
// outcome）不另出卡：buildTurns 把它并进同 interaction_id 的 show_form 工具行
// （content 的 output.answer），工具卡据此固化「已提交 / 已拒绝 / 已关闭」。
// 覆盖：判据 / 历史路径 / 直播路径 / 工具步不在窗口的回落 / 无作答不动。
// ============================================================
import { describe, it, expect } from 'vitest';
import { toHistoryMessages } from '../client/historyApi.ts';
import { buildTurns, historyRowToChatMessage, isFormAnswer } from '../client/feed.ts';

const FORM = { title: '收集', fields: [{ key: 'name', label: '姓名', type: 'text', required: true }] };
const FORM_RESULT = JSON.stringify({ ok: true, output: { status: 'awaiting_user', interaction_id: 'dur-form-1', form: FORM } });
const ANSWER = { interactionId: 'dur-form-1', outcome: 'submitted', values: { name: '张三' }, form: FORM };

/** show_form 工具步：assistant（toolCalls）+ tool 行（content = 工具结果 JSON） */
function formStep(turn: string) {
  return [
    { id: 'a1', role: 'agent', content: '', thinking: 't', agent_id: 'a', timestamp: 1000, turnId: turn, toolCalls: [{ id: 'c1', name: 'show_form', args: '{"title":"收集"}' }] },
    { id: 't1', role: 'tool', tool_call_id: 'c1', name: 'show_form', toolName: 'show_form', content: FORM_RESULT, agent_id: 'a', timestamp: 1100, turnId: turn },
  ] as never[];
}
/** 作答行（late-reply 事件行投影同形） */
const answerRow = () => ({ role: 'context', content: '[系统通知] 你此前发起的表单「收集」用户已提交', source: 'durable-interaction', label: '用户已提交表单', agent_id: 'a', message_id: 'local-1', timestamp: 3000, seq: 3, origin: 'interaction', delivery: 'queue', payload: ANSWER });
const answerLive = () => ({ id: 'local-1', role: 'event', content: '用户已提交表单', agent_id: 'system', timestamp: 3000, source: { kind: 'durable-interaction', summary: '' }, payload: ANSWER, persistedMsgId: 'local-1', delivery: 'queue', origin: 'interaction' } as never);

const toolOutputOf = (turns: ReturnType<typeof buildTurns>) => JSON.parse(turns[0]!.steps[0]!.tools[0]!.content) as { output: { answer?: unknown; interaction_id?: string } };
const cardsOf = (turns: ReturnType<typeof buildTurns>) => turns.flatMap((t) => t.injects ?? []);

describe('isFormAnswer 判据', () => {
  it('三态 outcome + 关联键为真；ask 作答（answered）/ 无关联键为假', () => {
    expect(isFormAnswer({ interactionId: 'x', outcome: 'submitted' })).toBe(true);
    expect(isFormAnswer({ interactionId: 'x', outcome: 'declined' })).toBe(true);
    expect(isFormAnswer({ interactionId: 'x', outcome: 'cancelled' })).toBe(true);
    expect(isFormAnswer({ interactionId: 'x', outcome: 'answered' })).toBe(false);
    expect(isFormAnswer({ outcome: 'submitted' })).toBe(false);
    expect(isFormAnswer(undefined)).toBe(false);
  });
});

describe('表单作答回并（作答行并进 show_form 工具行）', () => {
  it('历史路径：作答行并进工具行 output.answer，不另出卡 / 分隔行', () => {
    const rows = toHistoryMessages([answerRow()] as never, 'a~user').map((r) => historyRowToChatMessage(r as never));
    const turns = buildTurns([...formStep('run-1'), rows[0]!, ...formStep('run-2').map((m) => Object.assign(m, { toolCalls: [], name: 'math' }))]);
    expect(turns.filter((t) => t.final?.role === 'event')).toHaveLength(0);
    expect(cardsOf(turns)).toHaveLength(0);
    const out = toolOutputOf(turns).output;
    expect(out.interaction_id).toBe('dur-form-1');
    expect(out.answer).toEqual(ANSWER);
  });

  it('直播路径（context-injected 帧行）：同样并进工具行', () => {
    const turns = buildTurns([...formStep('run-1'), answerLive()]);
    expect(cardsOf(turns)).toHaveLength(0);
    expect(toolOutputOf(turns).output.answer).toEqual(ANSWER);
  });

  it('工具步不在窗口（分页切掉）→ 作答行独立成卡（回落，不丢事实）', () => {
    const answered = historyRowToChatMessage(toHistoryMessages([answerRow()] as never, 'a~user')[0] as never);
    const turns = buildTurns([answered]);
    expect(cardsOf(turns)).toMatchObject([{ kind: 'durable-interaction', label: '用户已提交表单', payload: ANSWER }]);
  });

  it('无作答行 → 工具行 content 原样（等待态由工具卡自己画）', () => {
    const turns = buildTurns(formStep('run-1'));
    expect(toolOutputOf(turns).output.answer).toBeUndefined();
    expect(turns[0]!.steps[0]!.tools[0]!.content).toBe(FORM_RESULT);
  });
});
