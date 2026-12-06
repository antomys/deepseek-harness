/**
 * Optional task model: validation against registered LLM providers, storage through create, edit, view, and list, and
 * selection in the Session that each `new` or `new_once` delivery opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createRRuleScheduleRecord, ScheduleId, ScheduleInputError } from '../src/domain.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import { scheduleTaskSchema, type ScheduleTask } from '../src/storage.ts'
import type { ScheduleCatalogEntry, ScheduleCreateRequest, ScheduleModelSelection } from '../src/types.ts'
import { agentFor, harness, seededTask, type HarnessAgent } from './harness.ts'

const HAIKU: ScheduleModelSelection = { provider: 'claude-code-oauth', model: 'claude-haiku-5-5', reasoningEffort: 'low' }
const OPUS: ScheduleModelSelection = { provider: 'claude-code-oauth', model: 'claude-opus-5-5' }
const RRULE = 'DTSTART:20260916T010000Z\nRRULE:FREQ=DAILY'
const REQUEST: ScheduleCreateRequest = {
  title: 'Daily report', prompt: 'Write the report', timing: { kind: 'rrule', rrule: RRULE }, target: { kind: 'new' },
}

const active: Awaited<ReturnType<typeof harness>>[] = []
const runtimes: ScheduleRuntime[] = []
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime('2026-09-16T00:00:00Z') })
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map(runtime => runtime.dispose()))
  await Promise.all(active.splice(0).map(test => test.ctx.fiber.dispose()))
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** LLM runtime with one registered provider whose adapter knows Haiku and Opus, and Haiku's `low` effort only. */
function fakeLlm() {
  const resolveCallConfig = vi.fn(async (config: LlmCallConfig) => {
    if (config.model !== HAIKU.model && config.model !== OPUS.model) throw new Error(`unknown model "${config.model}"`)
    if (config.reasoningEffort !== undefined && config.reasoningEffort !== 'low') {
      throw new Error(`unsupported reasoning effort "${config.reasoningEffort}"`)
    }
    return config
  })
  return { listProviders: () => [{ id: 'claude-code-oauth' }, { id: 'deepseek' }], resolveCallConfig }
}

/** Mount the Schedule harness with the fake LLM runtime, or without any when `withLlm` is false. */
async function setup(withLlm = true) {
  const llm = fakeLlm()
  const test = await harness({
    onContext: (ctx: Context) => { if (withLlm) ctx.provide('llm', llm as never) },
  })
  active.push(test)
  return { ...test, llm }
}

/** Expect one Schedule input rejection with its stable code and message. */
async function rejects(promise: Promise<unknown>, message: string | RegExp): Promise<void> {
  const error = await promise.then(() => undefined, (error: unknown) => error)
  expect(error).toBeInstanceOf(ScheduleInputError)
  expect((error as ScheduleInputError).code).toBe('invalid_rule')
  expect((error as ScheduleInputError).message).toMatch(message)
}

function modelOf(entry: unknown): ScheduleModelSelection | undefined {
  return (entry as ScheduleCatalogEntry).model
}

describe('task model management', () => {
  it('stores a validated model and reports it from create, view, and list', async () => {
    const test = await setup()
    const created = await test.service.create({ ...REQUEST, model: HAIKU })
    expect(created.model).toEqual(HAIKU)
    expect(test.llm.resolveCallConfig).toHaveBeenCalledWith(HAIKU, undefined)
    expect(modelOf(await test.service.view({ id: created.id }))).toEqual(HAIKU)
    expect((await test.service.list()).items.map(item => item.model)).toEqual([HAIKU])
  })

  it('leaves a task without a model unchanged and without a model member', async () => {
    const test = await setup()
    const created = await test.service.create(REQUEST)
    expect('model' in created).toBe(false)
    expect('model' in (await test.service.view({ id: created.id }))).toBe(false)
    expect(test.llm.resolveCallConfig).not.toHaveBeenCalled()
  })

  it('rejects an unregistered provider with the available providers', async () => {
    const test = await setup()
    await rejects(test.service.create({ ...REQUEST, model: { provider: 'nope', model: 'x' } }),
      'LLM provider "nope" is not registered; available providers: claude-code-oauth, deepseek.')
    expect((await test.service.list()).total).toBe(0)
  })

  it('rejects a model or effort the provider adapter does not resolve', async () => {
    const test = await setup()
    await rejects(test.service.create({ ...REQUEST, model: { provider: 'claude-code-oauth', model: 'gpt-x' } }),
      'model "claude-code-oauth/gpt-x" is unavailable: unknown model "gpt-x"')
    await rejects(test.service.create({ ...REQUEST, model: { ...HAIKU, reasoningEffort: 'max' } }),
      /unsupported reasoning effort "max"/)
    expect((await test.service.list()).total).toBe(0)
  })

  it('names an empty provider list and a non-Error adapter rejection', async () => {
    const test = await setup()
    vi.spyOn(test.llm, 'listProviders').mockReturnValueOnce([])
    await rejects(test.service.create({ ...REQUEST, model: HAIKU }),
      'LLM provider "claude-code-oauth" is not registered; available providers: (none).')
    test.llm.resolveCallConfig.mockRejectedValueOnce('offline')
    await rejects(test.service.create({ ...REQUEST, model: HAIKU }), 'model "claude-code-oauth/claude-haiku-5-5" is unavailable: offline')
  })

  it('rejects empty model fields and a Host without an LLM runtime', async () => {
    const test = await setup()
    await rejects(test.service.create({ ...REQUEST, model: { provider: '', model: 'x' } }), /must be non-empty/)
    const bare = await setup(false)
    await rejects(bare.service.create({ ...REQUEST, model: HAIKU }), 'This Host has no LLM runtime to validate a model.')
  })

  it('rejects a model for an existing-Session target', async () => {
    const test = await setup()
    await rejects(test.service.create({
      ...REQUEST, target: { kind: 'session', sessionId: SessionId('existing') }, model: HAIKU,
    }), /model requires a new or new_once target/)
  })

  it('sets, changes, keeps, and clears the model on edit', async () => {
    const test = await setup()
    const created = await test.service.create({ ...REQUEST, target: { kind: 'new_once' } })
    const set = await test.service.edit({ id: created.id, action: 'update', patch: { model: HAIKU } })
    expect(modelOf(set)).toEqual(HAIKU)
    const changed = await test.service.edit({ id: created.id, action: 'update', patch: { model: OPUS } })
    expect(modelOf(changed)).toEqual(OPUS)
    const kept = await test.service.edit({ id: created.id, action: 'update', patch: { title: 'Renamed' } })
    expect(modelOf(kept)).toEqual(OPUS)
    const cleared = await test.service.edit({ id: created.id, action: 'update', patch: { model: null } })
    expect('model' in (cleared as ScheduleCatalogEntry)).toBe(false)
    expect('model' in (await test.service.view({ id: created.id }))).toBe(false)
  })

  it('rejects an invalid edit model and retargeting a modeled task to an existing Session', async () => {
    const test = await setup()
    const created = await test.service.create({ ...REQUEST, model: HAIKU })
    await rejects(test.service.edit({ id: created.id, action: 'update', patch: { model: { provider: 'nope', model: 'x' } } }),
      /not registered/)
    await rejects(test.service.edit({
      id: created.id, action: 'update', patch: { target: { kind: 'session', sessionId: SessionId('existing') } },
    }), /clear it with model: null/)
    const retargeted = await test.service.edit({
      id: created.id, action: 'update', patch: { target: { kind: 'session', sessionId: SessionId('existing') }, model: null },
    })
    expect((retargeted as ScheduleCatalogEntry).target).toEqual({ kind: 'session', sessionId: 'existing' })
    expect('model' in (retargeted as ScheduleCatalogEntry)).toBe(false)
  })

  it('reads a stored row without a model and round-trips one with a model', () => {
    const record = createRRuleScheduleRecord(ScheduleId('task'), 'Task', 'Do work', RRULE, Date.now())
    const legacy = seededTask(record, { kind: 'new', create: {} })
    expect('model' in legacy).toBe(false)
    const modeled = seededTask(record, { kind: 'new', create: {} }, { model: HAIKU })
    expect(scheduleTaskSchema.parse(JSON.parse(JSON.stringify(modeled))).model).toEqual(HAIKU)
    expect(() => scheduleTaskSchema.parse({ ...modeled, model: { provider: 'p' } })).toThrow()
  })
})

describe('task model delivery', () => {
  async function deliver(target: ScheduleTask['target'], model?: ScheduleModelSelection) {
    const test = await harness()
    active.push(test)
    const agents = new Map<string, HarnessAgent>()
    const select = vi.fn()
    test.resolve.mockImplementation(async (id) => {
      const agent = agents.get(id)
      return agent === undefined ? { error: new RemoteError('session/not-found', `missing ${id}`, { sessionId: id }) } : { agent }
    })
    test.createSession.mockImplementation(async (request) => {
      const agent = agentFor(test.ctx, request.sessionId)
      agents.set(request.sessionId!, { ...agent, model: { current: () => undefined, select } })
      return { sessionId: request.sessionId! }
    })
    const record = createRRuleScheduleRecord(ScheduleId('task'), 'Task', 'Do work', 'DTSTART:20260916T000001Z\nRRULE:FREQ=DAILY;COUNT=1', Date.now())
    const tasks = [seededTask(record, target, model === undefined ? {} : { model })]
    const runtime = new ScheduleRuntime(test.ctx, () => tasks, work => work(), async (next) => { tasks[0] = next }, () => {},
      { retention: { days: 30, records: 200 }, newSessionIntervalMs: 60_000 }, test.resolveAgent)
    runtimes.push(runtime)
    const result = await runtime.runNow(ScheduleId('task'))
    expect(result?.admitted).toBe(true)
    return { test, select }
  }

  it('selects the task model in the Session a new delivery creates, before the delivery', async () => {
    const { test, select } = await deliver({ kind: 'new', create: { cwd: '/work', agentPreset: 'research' } }, HAIKU)
    expect(test.createSession).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/work', agentPreset: 'research' }))
    expect(select).toHaveBeenCalledExactlyOnceWith(HAIKU)
  })

  it('selects the task model in the reserved new_once Session', async () => {
    const { select } = await deliver({ kind: 'new_once', sessionId: SessionId('reserved'), create: {} }, OPUS)
    expect(select).toHaveBeenCalledExactlyOnceWith(OPUS)
  })

  it('selects nothing for a task without a model', async () => {
    const { select } = await deliver({ kind: 'new', create: {} })
    expect(select).not.toHaveBeenCalled()
  })
})
