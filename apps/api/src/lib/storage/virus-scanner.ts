// Virus scanning of uploaded documents (spec 36, PRD §12: "failed scans quarantine the file"). One small interface so
// the scanner is a one-class decision. The production scanner (ClamAV, or a vendor's API) is not chosen yet — a deploy
// blocker in todos.md. Until then there are two, and neither runs in production:
//   - `EicarTestScanner` finds the EICAR test string, the industry-standard harmless "virus", so the quarantine path is
//     tested end to end (the development and test default);
//   - `NoopScanner` passes everything, for a machine where even that is in the way.
import { env } from "../env.js";

export type ScanResult = { clean: true } | { clean: false; threat: string };

export interface VirusScanner {
  readonly name: string;
  /** Throws when the scan itself could not be done — the job retries, and quarantines the file once retries run out. */
  scan(bytes: Buffer): Promise<ScanResult>;
}

/** A scanner that may not run where real files arrive. */
export class ScannerNotAllowedError extends Error {
  constructor(scanner: string) {
    super(`The ${scanner} virus scanner does not scan for real viruses and cannot run when NODE_ENV=production. Configure a production scanner.`);
    this.name = "ScannerNotAllowedError";
  }
}

const refuseInProduction = (scanner: string, nodeEnv: string): void => {
  if (nodeEnv === "production") throw new ScannerNotAllowedError(scanner);
};

export class NoopScanner implements VirusScanner {
  readonly name = "noop";

  constructor(nodeEnv: string = env.NODE_ENV) {
    refuseInProduction(this.name, nodeEnv);
  }

  async scan(): Promise<ScanResult> {
    return { clean: true };
  }
}

/** The 68-character EICAR anti-virus test file (eicar.org). Harmless; every real scanner reports it. */
export const EICAR_TEST_STRING = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

export class EicarTestScanner implements VirusScanner {
  readonly name = "eicar";

  constructor(nodeEnv: string = env.NODE_ENV) {
    refuseInProduction(this.name, nodeEnv);
  }

  async scan(bytes: Buffer): Promise<ScanResult> {
    return bytes.includes(EICAR_TEST_STRING, 0, "latin1") ? { clean: false, threat: "EICAR-Test-File" } : { clean: true };
  }
}

export const createVirusScanner = (): VirusScanner => (env.VIRUS_SCANNER === "noop" ? new NoopScanner() : new EicarTestScanner());

let current: VirusScanner | null = null;

/** The configured scanner, made on first use: in production that throws, so the scan job fails and retries. */
export const getVirusScanner = (): VirusScanner => {
  current ??= createVirusScanner();
  return current;
};

/** For tests: a scanner of their own, or `null` to go back to the configured one. */
export const setVirusScanner = (scanner: VirusScanner | null): void => {
  current = scanner;
};
