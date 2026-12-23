import { AlertCircle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type LoadErrorProps = {
  /** What could not be loaded, in plain words, such as "calls". */
  what: string;
  /** Called by the Try again button, usually the query's refetch. */
  onRetry?: () => void;
  /** True while a retry is running, so the button can't be pressed twice. */
  retrying?: boolean;
  className?: string;
};

/**
 * Shown when a page's data failed to load, so a failure never looks like an
 * empty list or a row of zeros.
 */
export function LoadError({ what, onRetry, retrying = false, className }: LoadErrorProps) {
  return (
    <div
      role="alert"
      data-testid="load-error"
      className={cn("flex flex-col items-start gap-3 rounded-lg border border-destructive/50 p-4 text-sm sm:flex-row sm:items-center sm:justify-between", className)}
    >
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <p>
          <span className="font-medium">We couldn't load your {what}.</span>{" "}
          <span className="text-muted-foreground">Check your connection, then try again.</span>
        </p>
      </div>
      {onRetry && (
        <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={retrying} data-testid="button-load-error-retry">
          <RotateCw className={cn("mr-2 h-4 w-4", retrying && "animate-spin")} aria-hidden="true" />
          {retrying ? "Trying again…" : "Try again"}
        </Button>
      )}
    </div>
  );
}
