/** The existing task rule menu treatment shared by target and timing fields. */
import { useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ModelCatalog, ModelCatalogModel, ModelProviderGroup } from '@deepseek-ai/dsh-api-remotes/client'
import type { ScheduleModelSelection } from '@deepseek-ai/dsh-schedule/client'
import { Button, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { TaskMenu } from './TaskMenu.tsx'
import type { TaskMenuEntry } from './TaskMenu.tsx'
import { zoneChoices, zoneName } from './schedule-format.ts'
import { loadRecentTimeZones, rememberTimeZone } from './recent-time-zones.ts'
import css from './TaskManagerPage.module.css'

/** Model catalog load lifecycle for the task editor. */
export type ModelCatalogLoad = 'idle' | 'loading' | 'error' | ModelCatalog

/** A labelled menu row using the current task detail's trigger, portal, and keyboard behavior. */
export function RuleSelectRow({ label, value, current, items, disabled, onChange, onOpen, onDismiss, header, listClassName }: {
  readonly label: string
  readonly value: string
  readonly current: string
  readonly items: readonly TaskMenuEntry[]
  readonly disabled: boolean
  readonly onChange: (value: string) => void
  readonly onOpen?: () => void
  readonly onDismiss?: () => void
  readonly header?: ReactNode
  readonly listClassName?: string | undefined
}): ReactNode {
  const [open, setOpen] = useState(false)
  const close = (): void => { setOpen(false); onDismiss?.() }
  return <TaskMenu className={css.ruleRowMenu} open={open && !disabled} onClose={close}
    items={items} selectedId={value} align="end" portal header={header} listClassName={listClassName}
    onSelect={(id) => { close(); onChange(id) }}
    anchor={<button type="button" className={css.ruleValue} disabled={disabled}
      aria-haspopup="menu" aria-expanded={open && !disabled} onClick={() => { if (open) close(); else { onOpen?.(); setOpen(true) } }}>
      <span className={css.ruleLabel}>{label}</span>{' '}
      <span className={clsx(css.ruleValueFace, css.ruleControl)}><span className={css.ruleCurrent}>{current}</span>
        <IconChevronDownOutlineRegular /></span>
    </button>} />
}

/** The current task detail's searchable, localized zone menu with recent choices. */
export function RuleZoneRow({ value, disabled, onChange, t }: PropsLocale<'schedule.manager'> & {
  readonly value: string
  readonly disabled: boolean
  readonly onChange: (value: string) => void
}): ReactNode {
  const systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const [query, setQuery] = useState('')
  const [recent, setRecent] = useState(() => loadRecentTimeZones(systemZone))
  const id = useId()
  const catalog = useMemo(() => {
    const byLabel = new Map<string, { id: string; label: string; zones: string[] }>()
    const at = Date.now()
    for (const zone of zoneChoices(value, systemZone, at)) {
      const label = zoneName(zone, systemZone, t, at)
      const existing = byLabel.get(label)
      if (existing === undefined) byLabel.set(label, { id: zone, label, zones: [zone] })
      else { existing.zones.push(zone); if (zone === value) existing.id = zone }
    }
    return [...byLabel.values()]
  }, [value, systemZone, t])
  const normalized = query.trim().toLocaleLowerCase(t('time.locale'))
  const matches = catalog.filter(item => `${item.zones.join(' ')} ${item.label}`.toLocaleLowerCase(t('time.locale')).includes(normalized))
    .map(item => ({ ...item, id: item.zones.find(zone => zone.toLocaleLowerCase(t('time.locale')) === normalized) ?? item.id }))
  const recentItems = normalized === '' ? recent.flatMap((zone) => {
    const item = catalog.find(item => item.zones.includes(zone))
    return item === undefined ? [] : [{ ...item, id: zone }]
  }).filter((item, index, items) => items.findIndex(candidate => candidate.label === item.label) === index) : []
  const available = matches.filter(item => !recentItems.some(recent => recent.label === item.label))
  const items: readonly TaskMenuEntry[] = recentItems.length === 0 ? available : available.length === 0 ? recentItems
    : [...recentItems, { type: 'separator', id: `${id}-recent` }, ...available]
  return <RuleSelectRow label={t('timing.zone')} value={value} current={zoneName(value, systemZone, t)} disabled={disabled}
    onDismiss={() => { setQuery('') }}
    items={items.length === 0 ? [{ id: `${id}-empty`, label: t('timing.zoneNoResults'), disabled: true }] : items}
    listClassName={css.zoneMenu} header={<input className={css.zoneSearch} type="search" value={query} data-menu-field=""
      placeholder={t('timing.zoneSearch')} aria-label={t('timing.zoneSearch')} onChange={(event) => { setQuery(event.target.value) }} />}
    onChange={(zone) => { setQuery(''); setRecent(recent => rememberTimeZone(recent, zone)); onChange(zone) }} />
}

/** The composer picker's order: the account provider, then the official one, then the rest as listed. */
function orderProviders(groups: readonly ModelProviderGroup[]): ModelProviderGroup[] {
  const rank = (id: string): number => id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2
  return groups.toSorted((left, right) => rank(left.id) - rank(right.id))
}

function modelKey(provider: string, model: string): string {
  return `${provider}\0${model}`
}

function formatStoredModel(value: ScheduleModelSelection): string {
  return `${value.provider}/${value.model}${value.reasoningEffort === undefined ? '' : ` · ${value.reasoningEffort}`}`
}

/** Task model and optional reasoning-effort selectors over the Host's advertised catalog. */
export function RuleModelRow({ value, catalog, disabled, onChange, onRetry, t }: PropsLocale<'schedule.manager'> & {
  readonly value: ScheduleModelSelection | undefined
  readonly catalog: ModelCatalogLoad
  readonly disabled: boolean
  readonly onChange: (model: ScheduleModelSelection | undefined) => void
  readonly onRetry: () => void
}): ReactNode {
  const [query, setQuery] = useState('')
  const id = useId()
  const groups = useMemo(
    () => typeof catalog === 'object' ? orderProviders(catalog.groups) : [],
    [catalog],
  )
  const byKey = useMemo(() => {
    const map = new Map<string, { group: ModelProviderGroup; model: ModelCatalogModel }>()
    for (const group of groups) {
      for (const model of group.models) map.set(modelKey(group.id, model.id), { group, model })
    }
    return map
  }, [groups])
  const selectedKey = value === undefined ? '' : modelKey(value.provider, value.model)
  const matched = value === undefined ? undefined : byKey.get(selectedKey)
  const reasoning = matched?.model.reasoning
  const hasEffortRow = value !== undefined && reasoning !== undefined && reasoning.efforts.length > 0
  const currentModelLabel = value === undefined
    ? t('host.modelDefault')
    : matched === undefined
      ? formatStoredModel(value)
      : hasEffortRow || value.reasoningEffort === undefined
        ? matched.model.name
        : `${matched.model.name} · ${value.reasoningEffort}`
  const locale = t('time.locale')
  const showSearch = byKey.size > 4
  const normalized = showSearch ? query.trim().toLocaleLowerCase(locale) : ''
  const items: TaskMenuEntry[] = []
  if (normalized === '' || t('host.modelDefault').toLocaleLowerCase(locale).includes(normalized)) {
    items.push({ id: '', label: t('host.modelDefault') })
  }
  if (value !== undefined && matched === undefined && typeof catalog === 'object' && normalized === '') {
    items.push({ id: selectedKey, label: formatStoredModel(value) })
  }
  const filteredGroups = groups.map(group => ({
    ...group,
    models: normalized === ''
      ? group.models
      : group.models.filter(model => `${group.name} ${group.id} ${model.name} ${model.id}`.toLocaleLowerCase(locale).includes(normalized)),
  })).filter(group => group.models.length > 0)
  const appendSeparator = (): void => {
    if (items.length > 0) items.push({ type: 'separator', id: `${id}-sep` })
  }
  if (filteredGroups.length > 0) {
    appendSeparator()
    for (const group of filteredGroups) {
      items.push({ type: 'label', id: `${id}-group-${group.id}`, text: group.name })
      for (const model of group.models) items.push({ id: modelKey(group.id, model.id), label: model.name })
    }
  } else if (catalog === 'loading' || catalog === 'idle') {
    appendSeparator()
    items.push({ id: `${id}-loading`, label: t('host.modelsLoading'), disabled: true })
  } else if (catalog === 'error') {
    // Error and Retry render in the pinned menu header.
  } else if (normalized !== '') {
    if (items.length === 0) items.push({ id: `${id}-empty`, label: t('host.modelNoResults'), disabled: true })
  } else {
    appendSeparator()
    items.push({ id: `${id}-empty`, label: t('host.modelsEmpty'), disabled: true })
  }
  const header = catalog === 'error'
    ? <div className={css.modelMenuError} role="alert">
      <span>{t('host.modelsError')}</span>
      <Button size="sm" onClick={onRetry}>{t('list.retry')}</Button>
    </div>
    : showSearch
      ? <input className={css.zoneSearch} type="search" value={query} data-menu-field=""
        placeholder={t('host.modelSearch')} aria-label={t('host.modelSearch')}
        onChange={(event) => { setQuery(event.target.value) }} />
      : undefined
  const effortRow = value === undefined || reasoning === undefined || reasoning.efforts.length === 0 ? null : (() => {
    const selected = value
    const effectiveEffort = selected.reasoningEffort ?? reasoning.defaultEffort ?? ''
    const effortItems: { id: string; label: string }[] = [
      ...(reasoning.defaultEffort === undefined ? [{ id: '', label: t('host.effortDefault') }] : []),
      ...reasoning.efforts.map(level => ({ id: level.id, label: level.name })),
      ...(effectiveEffort !== '' && !reasoning.efforts.some(level => level.id === effectiveEffort)
        ? [{ id: effectiveEffort, label: effectiveEffort }] : []),
    ]
    return <RuleSelectRow label={t('host.effort')} value={effectiveEffort}
      current={(effortItems.find(item => item.id === effectiveEffort) as { label: string }).label}
      disabled={disabled} items={effortItems}
      onChange={(nextEffort) => {
        if (nextEffort === effectiveEffort) return
        onChange(nextEffort === ''
          ? { provider: selected.provider, model: selected.model }
          : { provider: selected.provider, model: selected.model, reasoningEffort: nextEffort })
      }} />
  })()
  return <>
    <RuleSelectRow label={t('host.model')} value={selectedKey} current={currentModelLabel} disabled={disabled}
      items={items} listClassName={css.modelMenu} header={header}
      onOpen={() => { if (catalog === 'error') onRetry() }}
      onDismiss={() => { setQuery('') }}
      onChange={(pickedId) => {
        setQuery('')
        if (pickedId === selectedKey) return
        const picked = byKey.get(pickedId)
        onChange(picked === undefined ? undefined : { provider: picked.group.id, model: picked.model.id })
      }} />
    {effortRow}
  </>
}
