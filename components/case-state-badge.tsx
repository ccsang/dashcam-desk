import {
  CircleDashed,
  FileOutput,
  Send,
  Clock3,
  CircleCheck,
  CircleX,
  CircleMinus,
  MessagesSquare,
  MessageSquareCheck,
} from 'lucide-react';
import { Badge } from './ui/badge';
import { caseStateLabels, type CaseState } from '../lib/history/lifecycle';

// Semantic colors are paired with a distinct icon and the full state name.
const appearance = {
  unreviewed: {
    icon: CircleDashed,
    color: 'bg-secondary text-muted-foreground',
  },
  awaiting_export: {
    icon: FileOutput,
    color: 'bg-secondary text-muted-foreground',
  },
  awaiting_submission: {
    icon: Send,
    color: 'bg-accent text-accent-foreground',
  },
  awaiting_review: {
    icon: Clock3,
    color:
      'bg-secondary text-muted-foreground',
  },
  approved: {
    icon: CircleCheck,
    color: 'bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-200',
  },
  rejected: {
    icon: CircleX,
    color: 'bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200',
  },
  ignored: {
    icon: CircleMinus,
    color: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
  },
  offline_pending: {icon: MessagesSquare,color:'bg-secondary text-muted-foreground'},
  offline_reported: {icon: MessageSquareCheck,color:'bg-secondary text-muted-foreground'},
} satisfies Record<CaseState, { icon: typeof CircleCheck; color: string }>;

export function CaseStateBadge({ state }: { state: CaseState }) {
  const { icon: Icon, color } = appearance[state];
  return (
    <Badge
      variant="secondary"
      className={`h-[22px] gap-1 rounded px-1.5 text-[11px] font-medium ${color}`}
    >
      <Icon aria-hidden="true" />
      {caseStateLabels[state]}
    </Badge>
  );
}
