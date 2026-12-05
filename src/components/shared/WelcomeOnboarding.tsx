import {
  ArrowRight,
  CheckCircle2,
  Code2,
  FolderOpen,
  Globe,
  Keyboard,
  Network,
  Rocket,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ToggleField } from '@/components/ui/spatial/ToggleField';
import { isElectron, isMac } from '@/lib/shared/platform';
import { secureStorage } from '@/lib/shared/secure-storage';
import { cn } from '@/lib/shared/utils';
import { useSettingsStore } from '@/store/useSettingsStore';

interface OnboardingStep {
  icon: React.ReactNode;
  title: string;
  description: string;
  tip: string;
  // 'privacy' renders an inline telemetry opt-out toggle below the description.
  kind?: 'privacy';
  // Steps for desktop-only features (e.g. the AI assistant) are filtered out on web.
  desktopOnly?: boolean;
}

const MOD = isMac() ? '⌘' : 'Ctrl';

const onboardingSteps: OnboardingStep[] = [
  {
    icon: <Send className="h-7 w-7 text-primary" />,
    title: 'Send your first request',
    description: 'Enter a URL in the request builder and click Send to make your first API call.',
    tip: `Press ${MOD}+↵ to quickly send a request`,
  },
  {
    icon: <Network className="h-7 w-7 text-info" />,
    title: 'One client, every protocol',
    description:
      'Restura is more than REST — test gRPC, GraphQL, WebSocket, Socket.IO, SSE, and MCP, plus Kafka and MQTT on desktop.',
    tip: 'Click "+" at the end of the tab bar for HTTP, or its ▾ caret to pick any protocol',
  },
  {
    desktopOnly: true,
    icon: <Sparkles className="h-7 w-7 text-fuchsia-400" />,
    title: 'Ask the AI assistant',
    description:
      'Chat with an AI that can read your current request and response to help debug failures, explain errors, and draft payloads.',
    tip: 'Your context is redacted — secrets and credentials are scrubbed before anything is sent',
  },
  {
    icon: <Globe className="h-7 w-7 text-success" />,
    title: 'Manage environments',
    description:
      'Create different environments (dev, staging, prod) and switch between them easily.',
    tip: 'Use {{variableName}} syntax in URLs to reference environment variables',
  },
  {
    icon: <FolderOpen className="h-7 w-7 text-warning" />,
    title: 'Organize with collections',
    description: 'Save your requests into collections for easy access and sharing with your team.',
    tip: 'Import from Postman, Insomnia, OpenAPI or Bruno with the import button at the top of the sidebar',
  },
  {
    icon: <Code2 className="h-7 w-7 text-primary" />,
    title: 'Generate code snippets',
    description:
      'Convert any request into code in multiple languages (cURL, Python, JavaScript, Go, and more).',
    tip: `Click the </> icon next to Send, or run "Generate code" from ${MOD}+K`,
  },
  {
    icon: <Keyboard className="h-7 w-7 text-cyan-400" />,
    title: 'Master keyboard shortcuts',
    description: `Work faster with keyboard shortcuts. Press ${MOD}+/ to see all available shortcuts.`,
    tip: `Use ${MOD}+K to open the command palette for quick actions`,
  },
  {
    kind: 'privacy',
    icon: <ShieldCheck className="h-7 w-7 text-success" />,
    title: 'Help improve Restura',
    description:
      'Crash & error reports help us fix bugs. Only the error message, stack, app version, and browser/OS info are sent — never your requests, URLs, headers, or response bodies. On desktop this also sends session health with a random install ID, so we can count active installs.',
    tip: 'Change this anytime in Settings → Privacy.',
  },
];

export const ONBOARDING_KEY = 'restura-onboarding-completed';

/** True once the user has finished (or skipped past) first-run onboarding. */
export function hasCompletedOnboarding(): boolean {
  return secureStorage.get(ONBOARDING_KEY) !== null;
}

/** Persist first-run completion so neither the tour nor the welcome screen reappears. */
export function markOnboardingComplete(): void {
  secureStorage.set(ONBOARDING_KEY, 'true');
}
/** Window event that reopens the tour from the start (e.g. from the command palette). */
export const REPLAY_ONBOARDING_EVENT = 'restura:replay-onboarding';

interface WelcomeOnboardingProps {
  /**
   * Open on its own for a first-time user. The web build shows the
   * FirstRunWelcome screen instead and keeps this tour replay-only.
   */
  autoOpen?: boolean;
}

export default function WelcomeOnboarding({ autoOpen = true }: WelcomeOnboardingProps = {}) {
  const [isOpen, setIsOpen] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);
  const telemetryEnabled = useSettingsStore((s) => s.settings.telemetry?.errorsEnabled ?? true);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  // AI is Electron-only; drop desktop-only steps on web so users aren't shown
  // features they can't use. isElectron() is constant per session.
  const steps = useMemo(
    () => onboardingSteps.filter((step) => !step.desktopOnly || isElectron()),
    []
  );

  useEffect(() => {
    // secureStorage wraps localStorage with try/catch (private mode / disabled
    // storage → null), so we don't hand-roll the guard here.
    if (autoOpen && !hasCompletedOnboarding()) {
      const timer = setTimeout(() => setIsOpen(true), 500);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [autoOpen]);

  useEffect(() => {
    const replay = () => {
      setCurrentStep(0);
      setIsOpen(true);
    };
    window.addEventListener(REPLAY_ONBOARDING_EVENT, replay);
    return () => window.removeEventListener(REPLAY_ONBOARDING_EVENT, replay);
  }, []);

  const handleNext = () => {
    if (currentStep < steps.length - 1) {
      setCurrentStep(currentStep + 1);
    } else {
      handleComplete();
    }
  };

  const handleComplete = () => {
    markOnboardingComplete();
    setIsOpen(false);
  };

  // Skipping must not bypass the privacy step: telemetry is on by default, and
  // completing the tour is what suppresses the step, so jump to it instead.
  const lastStep = steps.length - 1;
  const isLastStep = currentStep === lastStep;
  const handleSkip = () => setCurrentStep(lastStep);
  // Esc / outside-click is a skip, not an exit: route it to the privacy step
  // first, and persist completion only once that step has been seen.
  const handleOpenChange = (open: boolean) => {
    if (open) setIsOpen(true);
    else if (isLastStep) handleComplete();
    else handleSkip();
  };

  const currentStepData = steps[currentStep];

  if (!currentStepData) {
    return null;
  }

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader icon={Rocket}>
          <DialogTitle>Welcome to Restura</DialogTitle>
          <DialogDescription className="font-mono text-xs">
            Your modern API testing companion. Let&apos;s get you started.
          </DialogDescription>
        </DialogHeader>

        <div className="py-4">
          {/* Progress dots */}
          <div className="flex items-center justify-center gap-1.5 mb-6">
            {steps.map((_, idx) => (
              <div
                key={idx}
                className={cn(
                  'h-1.5 rounded-full transition-all duration-300',
                  idx === currentStep
                    ? 'w-6 bg-primary'
                    : idx < currentStep
                      ? 'w-1.5 bg-emerald-400'
                      : 'w-1.5 bg-border'
                )}
                aria-hidden="true"
              />
            ))}
          </div>

          {/* Step content */}
          <div className="text-center space-y-3">
            <div className="flex justify-center p-3 rounded-lg bg-sp-surface-hi border border-sp-line w-16 h-16 items-center mx-auto">
              {currentStepData.icon}
            </div>
            <h3 className="text-sm font-medium">{currentStepData.title}</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {currentStepData.description}
            </p>

            {/* Inline telemetry opt-out (privacy step only) */}
            {currentStepData.kind === 'privacy' && (
              <div className="flex items-center justify-between gap-3 rounded border border-border bg-muted/30 p-3 mt-3 text-left">
                <span className="text-xs">Send crash &amp; error reports</span>
                <ToggleField
                  checked={telemetryEnabled}
                  onChange={(v) => updateSettings({ telemetry: { errorsEnabled: v } })}
                  ariaLabel="Send crash and error reports"
                />
              </div>
            )}

            {/* Tip box */}
            <div className="bg-primary/5 border border-primary/20 rounded p-3 mt-3 text-left">
              <p className="text-xs text-primary flex items-start gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                {currentStepData.tip}
              </p>
            </div>
          </div>
        </div>

        <DialogFooter className="flex items-center justify-between sm:justify-between">
          {isLastStep ? (
            <span />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleSkip}
              className="text-muted-foreground text-xs"
            >
              Skip Tour
            </Button>
          )}
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-muted-foreground">
              {currentStep + 1}/{steps.length}
            </span>
            {currentStep > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCurrentStep(currentStep - 1)}
                className="font-mono text-xs"
              >
                Back
              </Button>
            )}
            <Button variant="glow" size="sm" onClick={handleNext} className="font-mono text-xs">
              {isLastStep ? (
                'Get Started'
              ) : (
                <>
                  Next
                  <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
