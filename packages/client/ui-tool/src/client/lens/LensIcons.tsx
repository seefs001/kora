/** Compact SVG icons and tool-family icon selection for Tool Lens surfaces. */
import type { ReactElement } from 'react'
import {
  IconApiOutlineRegular,
  IconBranchOutlineRegular,
  IconBrowseOutlineRegular,
  IconChecklistOutlineRegular,
  IconClockOutlineRegular,
  IconCodeOutlineRegular,
  IconCordisPluginOutlineRegular,
  IconEditOutlineRegular,
  IconGlobeOutlineRegular,
  IconGoalOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AGENT_TOOLS } from './extractors.ts'

/** Side-panel split-frame glyph used for open-in-sidebar actions. @returns Inline SVG element. */
export function IconSidePanel(): ReactElement {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" strokeWidth={1} aria-hidden="true">
      <rect x={2} y={3} width={12} height={10} rx={2} stroke="currentColor" strokeWidth={1.2} />
      <path d="M10 3.6V12.4" stroke="currentColor" strokeWidth={1.2} />
    </svg>
  )
}

/** Chat bubble glyph used for subagent conversation navigation. @returns Inline SVG element. */
export function IconChat(): ReactElement {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" strokeWidth={1} aria-hidden="true">
      <path d="M3 3.5h10v7H7l-3 2.5v-2.5H3z" stroke="currentColor" strokeWidth={1.1} strokeLinejoin="round" />
    </svg>
  )
}

/** Document lines glyph used for spilled full-output actions. @returns Inline SVG element. */
export function IconOutput(): ReactElement {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" strokeWidth={1} aria-hidden="true">
      <path d="M3.5 2.5h6l3 3v8h-9z" stroke="currentColor" strokeWidth={1.1} strokeLinejoin="round" />
      <path d="M5.5 8h5M5.5 10.5h3.5" stroke="currentColor" strokeWidth={1.1} strokeLinecap="round" />
    </svg>
  )
}

/** Stacked files glyph used for multi-file result drawers. @returns Inline SVG element. */
export function IconFiles(): ReactElement {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" strokeWidth={1} aria-hidden="true">
      <path d="M5 2.5h5l2.5 2.5v6.5H5z" stroke="currentColor" strokeWidth={1.1} strokeLinejoin="round" />
      <path d="M3.5 5v8.5h6.5" stroke="currentColor" strokeWidth={1.1} strokeLinejoin="round" />
    </svg>
  )
}

/** Diff document glyph used for Git changes quick actions. @returns Inline SVG element. */
export function IconGitDiff(): ReactElement {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" strokeWidth={1} aria-hidden="true">
      <path d="M3.5 2.5h6l3 3v8h-9z" stroke="currentColor" strokeWidth={1.1} strokeLinejoin="round" />
      <path d="M6 7.5h4M8 5.5v4M6 11h4" stroke="currentColor" strokeWidth={1.1} strokeLinecap="round" />
    </svg>
  )
}

/**
 * Select the leading product icon for a native Tool call row.
 * @param toolName - Wire tool name.
 * @returns Sized 14px icon element.
 */
export function nativeToolIcon(toolName: string): ReactElement {
  if (toolName === 'read' || toolName === 'web_fetch' || toolName.startsWith('document_') || toolName.startsWith('office_')) {
    return <IconBrowseOutlineRegular size={14} />
  }
  if (toolName === 'write' || toolName === 'edit' || toolName === 'apply_patch') {
    return <IconEditOutlineRegular size={14} />
  }
  if (toolName === 'bash' || toolName === 'pwsh') {
    return <IconApiOutlineRegular size={14} />
  }
  if (toolName === 'grep' || toolName === 'glob' || toolName === 'lsp' || toolName.startsWith('session_')) {
    return <IconSearchOutlineRegular size={14} />
  }
  if (toolName === 'web_search') {
    return <IconGlobeOutlineRegular size={14} />
  }
  if (AGENT_TOOLS.has(toolName)) {
    return <IconUsersOutlineRegular size={14} />
  }
  if (toolName.startsWith('schedule_')) {
    return <IconClockOutlineRegular size={14} />
  }
  if (toolName.endsWith('_goal')) {
    return <IconGoalOutlineRegular size={14} />
  }
  if (toolName.startsWith('cordis_')) {
    return <IconCordisPluginOutlineRegular size={14} />
  }
  if (toolName.startsWith('terminal_')) {
    return <IconCodeOutlineRegular size={14} />
  }
  if (toolName.startsWith('job_') || toolName.startsWith('team_task_')) {
    return <IconChecklistOutlineRegular size={14} />
  }
  if (toolName === 'workflow' || toolName === 'ralph') {
    return <IconBranchOutlineRegular size={14} />
  }
  return <IconSparkleRegular size={14} />
}
