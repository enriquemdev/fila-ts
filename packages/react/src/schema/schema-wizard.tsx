'use client';

import type { SchemaNode, WizardNode, WizardStep } from '@fila-ts/core';
import { cn } from 'cn';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import { Card, CardContent, CardFooter, CardHeader } from '../ui/card.tsx';
import { leavesOf, type NodeVisibility } from './form-state.ts';
import { gridColumnsClass } from './grid.ts';
import { SchemaIcon } from './schema-icon.tsx';

export interface SchemaWizardController {
  /** Validates the current step and advances if valid. Returns `true` if advanced. */
  readonly next: () => Promise<boolean>;
  /** Whether the wizard is currently on its last visible step. */
  readonly isLastStep: () => boolean;
}

export interface SchemaWizardConfig<L> {
  /** Validate the leaves of one step before advancing. Return `true` to allow advancing. */
  readonly validateStep?: (leaves: readonly L[]) => boolean | Promise<boolean>;
  /** Submit control rendered on the last visible step (instead of "Next"). */
  readonly submitAction?: ReactNode;
  /** Cancel control rendered in the wizard footer. */
  readonly cancelAction?: ReactNode;
  /** Called whenever the active step index or total visible steps change. */
  readonly onStepChange?: (state: {
    readonly stepIndex: number;
    readonly totalSteps: number;
    readonly isLastStep: boolean;
  }) => void;
  /** Override built-in English labels. */
  readonly labels?: {
    readonly previous?: string;
    readonly next?: string;
    readonly steps?: string;
  };
  /** Imperative controller (lets a parent form intercept Enter on non-final steps). */
  readonly controllerRef?: RefObject<SchemaWizardController | null>;
  /**
   * Render "Next" as a submit button, so Enter in a field advances the wizard (implicit form
   * submission). The host form's `onSubmit` MUST call `controllerRef.current.next()` instead of
   * submitting while `isLastStep()` is false.
   */
  readonly nextSubmits?: boolean;
  /** Override the node's `skippable` (an edit form: the record is already complete). */
  readonly skippable?: boolean;
  /** Render `submitAction` on every step, after "Next" (an edit form). Default: last step only. */
  readonly submitOnEveryStep?: boolean;
}

export interface SchemaWizardProps<L extends { readonly type: string }, C> {
  readonly node: WizardNode<L, C>;
  readonly nodeKey: string;
  readonly isNodeVisible: NodeVisibility<L, C>;
  readonly getLeafId?: ((leaf: L) => string) | undefined;
  readonly errorLeafIds?: ReadonlySet<string> | undefined;
  readonly revealLeaf?: { readonly id: string; readonly seq: number } | null | undefined;
  readonly keepMounted: boolean;
  readonly icons?: FilaIconRegistry | undefined;
  readonly config?: SchemaWizardConfig<L> | undefined;
  readonly renderNodes: (nodes: readonly SchemaNode<L, C>[], prefix: string) => ReactNode;
}

interface VisibleStep<L extends { readonly type: string }, C> {
  readonly key: string;
  readonly step: WizardStep<L, C>;
  readonly leaves: readonly L[];
  readonly leafIds: ReadonlySet<string> | null;
}

/**
 * Renders a `@fila-ts/core` `WizardNode`: multi-step layout with per-step client validation.
 *
 * Inactive steps remain mounted (`hidden`) when `keepMounted` is true so `react-hook-form` keeps
 * all step values intact and submits the complete form at once (docs/protocol.md §14.1).
 */
export function SchemaWizard<L extends { readonly type: string }, C>({
  node,
  nodeKey,
  isNodeVisible,
  getLeafId,
  errorLeafIds,
  revealLeaf,
  keepMounted,
  icons,
  config,
  renderNodes,
}: SchemaWizardProps<L, C>) {
  const visibleSteps = useMemo<VisibleStep<L, C>[]>(() => {
    const list: VisibleStep<L, C>[] = [];
    node.steps.forEach((step, index) => {
      const leaves = leavesOf(step.schema);
      if (!isNodeVisible(step, leaves)) return;
      const key = step.key ?? `${nodeKey}.steps.${index}`;
      const leafIds = getLeafId ? new Set(leaves.map(getLeafId)) : null;
      list.push({ key, step, leaves, leafIds });
    });
    return list;
  }, [getLeafId, isNodeVisible, node.steps, nodeKey]);

  const [selectedKey, setSelectedKey] = useState<string>(() => visibleSteps[0]?.key ?? '');
  const skippable = config?.skippable ?? node.skippable === true;
  const [validating, setValidating] = useState(false);
  const lastRevealSeqRef = useRef<number | null>(null);

  const rawIndex = visibleSteps.findIndex((item) => item.key === selectedKey);
  const currentIndex = Math.max(rawIndex, 0);
  const activeStep = visibleSteps[currentIndex];
  const isFirstStep = currentIndex === 0;
  const isLastStep = currentIndex >= visibleSteps.length - 1;

  const currentIndexRef = useRef(currentIndex);
  currentIndexRef.current = currentIndex;
  const visibleStepsRef = useRef(visibleSteps);
  visibleStepsRef.current = visibleSteps;
  const validateStepRef = useRef(config?.validateStep);
  validateStepRef.current = config?.validateStep;

  useEffect(() => {
    if (!revealLeaf || revealLeaf.seq === lastRevealSeqRef.current) return;
    lastRevealSeqRef.current = revealLeaf.seq;
    const match = visibleSteps.find((item) => item.leafIds?.has(revealLeaf.id));
    if (match) {
      setSelectedKey(match.key);
    }
  }, [revealLeaf, visibleSteps]);

  const onStepChange = config?.onStepChange;
  useEffect(() => {
    if (visibleSteps.length === 0) return;
    onStepChange?.({
      stepIndex: currentIndex,
      totalSteps: visibleSteps.length,
      isLastStep,
    });
  }, [currentIndex, isLastStep, onStepChange, visibleSteps.length]);

  const goToStep = useCallback(
    async (targetIndex: number): Promise<boolean> => {
      const steps = visibleStepsRef.current;
      const fromIndex = currentIndexRef.current;
      if (targetIndex < 0 || targetIndex >= steps.length || targetIndex === fromIndex) {
        return false;
      }

      // Moving backwards or with `skippable: true` never requires validation.
      if (targetIndex < fromIndex || skippable) {
        const target = steps[targetIndex];
        if (target) setSelectedKey(target.key);
        return true;
      }

      const validate = validateStepRef.current;
      if (!validate) {
        const target = steps[targetIndex];
        if (target) setSelectedKey(target.key);
        return true;
      }

      setValidating(true);
      try {
        for (let i = fromIndex; i < targetIndex; i++) {
          const stepItem = steps[i];
          if (!stepItem) continue;
          const valid = await validate(stepItem.leaves);
          if (!valid) {
            setSelectedKey(stepItem.key);
            return false;
          }
        }
        const target = steps[targetIndex];
        if (target) setSelectedKey(target.key);
        return true;
      } finally {
        setValidating(false);
      }
    },
    [skippable],
  );

  const goNext = useCallback(() => goToStep(currentIndexRef.current + 1), [goToStep]);
  const goPrevious = useCallback(() => {
    void goToStep(currentIndexRef.current - 1);
  }, [goToStep]);

  useEffect(() => {
    if (!config?.controllerRef) return;
    config.controllerRef.current = {
      next: goNext,
      isLastStep: () => currentIndexRef.current >= visibleStepsRef.current.length - 1,
    };
    return () => {
      if (config.controllerRef) {
        config.controllerRef.current = null;
      }
    };
  }, [config?.controllerRef, goNext]);

  if (visibleSteps.length === 0 || !activeStep) return null;

  const previousLabel = config?.labels?.previous ?? 'Previous';
  const nextLabel = config?.labels?.next ?? 'Next';
  const stepsNavLabel = config?.labels?.steps ?? 'Steps';

  return (
    <Card data-slot="schema-wizard">
      <CardHeader className="border-b">
        <nav aria-label={stepsNavLabel}>
          <ol className="flex flex-wrap items-center gap-2 sm:gap-3">
            {visibleSteps.map((item, index) => {
              const isCurrent = index === currentIndex;
              const isCompleted = index < currentIndex;
              const isFutureBlocked = !skippable && index > currentIndex + 1;
              let errorCount = 0;
              if (errorLeafIds && errorLeafIds.size > 0 && item.leafIds) {
                for (const id of item.leafIds) {
                  if (errorLeafIds.has(id)) errorCount++;
                }
              }
              return (
                <li key={item.key} className="flex items-center gap-2">
                  <button
                    data-slot="schema-wizard-step-button"
                    type="button"
                    disabled={validating || isFutureBlocked}
                    aria-current={isCurrent ? 'step' : undefined}
                    onClick={() => void goToStep(index)}
                    className={cn(
                      'inline-flex items-center gap-2 rounded-fila-lg px-2.5 py-1.5 text-left text-sm transition-colors outline-none',
                      'focus-visible:ring-3 focus-visible:ring-fila-ring/50',
                      'disabled:pointer-events-none disabled:opacity-50',
                      // The description inherits this color: muted text on a tinted background
                      // would fall below WCAG AA contrast.
                      isCurrent
                        ? 'bg-fila-muted font-medium text-fila-foreground'
                        : 'text-fila-muted-foreground hover:bg-fila-muted hover:text-fila-foreground',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'flex size-6 shrink-0 items-center justify-center rounded-full border font-medium text-xs',
                        isCurrent
                          ? 'border-fila-primary bg-fila-primary text-fila-primary-foreground'
                          : isCompleted
                            ? 'border-fila-primary/40 bg-fila-primary/10 text-fila-primary'
                            : 'border-fila-border bg-fila-background text-fila-muted-foreground',
                      )}
                    >
                      {isCompleted ? <CheckIcon className="size-3.5" /> : index + 1}
                    </span>
                    <span className="flex flex-col">
                      <span className="inline-flex items-center gap-1.5">
                        <SchemaIcon name={item.step.icon} icons={icons} />
                        <span>{item.step.label}</span>
                        {errorCount > 0 && (
                          <Badge
                            variant="destructive"
                            className="h-4 min-w-4 px-1 text-[10px]"
                            aria-label={`${errorCount} ${errorCount === 1 ? 'error' : 'errors'}`}
                          >
                            {errorCount}
                          </Badge>
                        )}
                      </span>
                      {item.step.description && (
                        <span className="font-normal text-xs">{item.step.description}</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </CardHeader>

      <CardContent className="pt-2 pb-4">
        {visibleSteps.map((item, index) => {
          const isCurrent = index === currentIndex;
          if (!keepMounted && !isCurrent) return null;
          return (
            <div
              key={item.key}
              hidden={!isCurrent}
              data-slot="schema-wizard-step"
              className="[&[hidden]]:hidden"
            >
              <div className={cn('grid gap-4', gridColumnsClass(item.step.columns))}>
                {renderNodes(item.step.schema, item.key)}
              </div>
            </div>
          );
        })}
      </CardContent>

      <CardFooter className="justify-between gap-2">
        <div className="flex items-center gap-2">
          {!isFirstStep && (
            <Button type="button" variant="outline" disabled={validating} onClick={goPrevious}>
              <ChevronLeftIcon aria-hidden data-icon="inline-start" />
              {previousLabel}
            </Button>
          )}
          {config?.cancelAction}
        </div>
        <div className="flex items-center gap-2">
          {!isLastStep && (
            <Button
              type={config?.nextSubmits ? 'submit' : 'button'}
              variant={config?.submitOnEveryStep ? 'outline' : 'default'}
              data-wizard-next=""
              disabled={validating}
              onClick={config?.nextSubmits ? undefined : () => void goNext()}
            >
              {nextLabel}
              <ChevronRightIcon aria-hidden data-icon="inline-end" />
            </Button>
          )}
          {(isLastStep || config?.submitOnEveryStep) && config?.submitAction}
        </div>
      </CardFooter>
    </Card>
  );
}
