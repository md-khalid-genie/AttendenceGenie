import { Check } from 'lucide-react';

/**
 * Progress rail for the verification flow.
 *
 * Shows every step up front so the employee knows what is coming — the camera
 * and location prompts are much less alarming when they were announced.
 */
export default function StepIndicator({ steps, currentIndex }) {
  return (
    <div className="px-5 pb-4 pt-5">
      <div className="flex items-center">
        {steps.map((step, i) => {
          const done = i < currentIndex;
          const active = i === currentIndex;

          return (
            <div key={step.key} className="flex min-w-0 flex-1 items-center last:flex-none">
              <div className="flex flex-col items-center gap-1.5">
                <span
                  className={`step-dot ${
                    done
                      ? 'bg-success text-white'
                      : active
                      ? 'bg-accent text-white ring-4 ring-accent/20'
                      : 'bg-slateish-200 text-slateish-500'
                  }`}
                  aria-current={active ? 'step' : undefined}
                >
                  {done ? <Check size={14} strokeWidth={3} /> : i + 1}
                </span>
                <span
                  className={`hidden text-[0.62rem] font-semibold uppercase tracking-wide sm:block ${
                    active ? 'text-accent' : done ? 'text-success' : 'text-slateish-400'
                  }`}
                >
                  {step.short}
                </span>
              </div>

              {i < steps.length - 1 && (
                <span
                  className={`mx-1.5 h-0.5 min-w-0 flex-1 rounded-full transition-colors duration-300 ${
                    done ? 'bg-success' : 'bg-slateish-200'
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>

      <p className="mt-3 text-center text-[0.72rem] font-medium text-slateish-500 sm:hidden">
        Step {currentIndex + 1} of {steps.length} — {steps[currentIndex]?.label}
      </p>
    </div>
  );
}
