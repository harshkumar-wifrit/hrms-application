import { ErrorState, ForbiddenState } from "@/components/states";
import type { Failure } from "./use-api-resource";

export function FailureView({ failure, onRetry }: { failure: Failure; onRetry: () => void }) {
  if (failure.kind === "forbidden") return <ForbiddenState variant="role" />;
  return <ErrorState message={failure.message} onRetry={onRetry} />;
}
