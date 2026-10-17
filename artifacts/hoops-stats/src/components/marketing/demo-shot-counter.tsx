import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
type CounterProps = { label: string; made: number; attempt: number; canUndoMake: boolean; canUndoMiss: boolean; onMake: () => void; onMiss: () => void; onUndoMake: () => void; onUndoMiss: () => void };

export function DemoShotCounter({ label, made, attempt, canUndoMake, canUndoMiss, onMake, onMiss, onUndoMake, onUndoMiss }: CounterProps) {
  const misses = attempt - made;
  return (
    <div className="flex flex-col border rounded-lg overflow-hidden bg-muted/20">
      <div className="bg-muted text-center py-1 text-xs font-bold tracking-widest text-muted-foreground">{label}</div>
      <div className="flex-1 flex flex-col items-center justify-center p-2 gap-1 tablet-landscape-lg:p-1.5">
        <div className="font-mono text-xl font-bold tracking-tighter tablet-landscape-lg:text-base">
          <span className="text-primary">{made}</span><span className="text-muted-foreground/50">/</span><span>{attempt}</span>
        </div>
      </div>
      <div className="grid grid-cols-2 divide-x divide-black/20 border-t">
        <Button
          variant="ghost"
          className="rounded-none h-14 tablet-landscape-lg:h-10 min-w-0 flex flex-col items-center justify-center gap-0.5 bg-green-600 text-white hover:bg-green-500 active:bg-green-700"
          onClick={onMake}
          onContextMenu={(e) => { e.preventDefault(); onUndoMake(); }}
        >
          <Check className="w-4 h-4 tablet-landscape-lg:w-3.5 tablet-landscape-lg:h-3.5 shrink-0" />
          <span className="text-[9px] font-bold leading-none whitespace-nowrap">MAKE</span>
        </Button>
        <Button
          variant="ghost"
          className="rounded-none h-14 tablet-landscape-lg:h-10 min-w-0 flex flex-col items-center justify-center gap-0.5 bg-red-600 text-white hover:bg-red-500 active:bg-red-700"
          onClick={onMiss}
          onContextMenu={(e) => { e.preventDefault(); onUndoMiss(); }}
        >
          <X className="w-4 h-4 tablet-landscape-lg:w-3.5 tablet-landscape-lg:h-3.5 shrink-0" />
          <span className="text-[9px] font-bold leading-none whitespace-nowrap">MISS</span>
        </Button>
      </div>
      {(made > 0 || misses > 0) && (
        <div className="grid grid-cols-2 divide-x divide-border border-t bg-muted/40">
          <Button
            variant="ghost"
            className="rounded-none h-7 tablet-landscape-lg:h-6 min-w-0 text-[10px] font-semibold text-muted-foreground hover:text-green-400 hover:bg-green-950/40 disabled:opacity-30 disabled:pointer-events-none px-1"
            onClick={onUndoMake}
            disabled={!canUndoMake}
            title="Undo last make"
          >
            −make
          </Button>
          <Button
            variant="ghost"
            className="rounded-none h-7 tablet-landscape-lg:h-6 min-w-0 text-[10px] font-semibold text-muted-foreground hover:text-red-400 hover:bg-red-950/40 disabled:opacity-30 disabled:pointer-events-none px-1"
            onClick={onUndoMiss}
            disabled={!canUndoMiss}
            title="Undo last miss"
          >
            −miss
          </Button>
        </div>
      )}
    </div>
  );
}

