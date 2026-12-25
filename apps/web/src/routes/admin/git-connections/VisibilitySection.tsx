import type {
  AdminGitConnectionRow,
  ProductRef,
  TeamRef,
  VisibilityRulePayload
} from '@ctxlayer/shared'
import { VisibilityRulesEditor } from '../../../components/visibility-editor'

export function VisibilitySection({
  row,
  teams,
  products,
  busy,
  onSave
}: {
  row: AdminGitConnectionRow
  teams: TeamRef[] | null
  products: ProductRef[] | null
  busy: boolean
  onSave: (rules: VisibilityRulePayload[]) => void
}) {
  return (
    <VisibilityRulesEditor
      rules={row.visibility}
      teams={teams}
      products={products}
      description="Who may connect their own account here and send changes back through its repositories. Mirrored docs stay readable by everyone, like all docs. With no rule, only admins can."
      busy={busy}
      onSave={onSave}
    />
  )
}
