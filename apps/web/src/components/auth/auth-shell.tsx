import type { ReactNode } from "react";

/** The split layout every signed-out page shares (sign in, forgot password, reset password, accept invite). */
export function AuthShell({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section className="hidden flex-col justify-between bg-primary p-10 text-primary-foreground lg:flex">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <span className="grid size-8 place-items-center rounded-lg bg-primary-foreground text-primary">H</span>
          HRMS
        </div>
        <div className="max-w-md space-y-2">
          <p className="text-2xl font-semibold leading-snug">Attendance, leave and people records — one module at a time.</p>
          <p className="text-primary-foreground/80">Punches from your biometric devices show up here within minutes.</p>
        </div>
        <p className="text-xs text-primary-foreground/70">Data hosted in India (ap-south-1) · DPDP Act 2023</p>
      </section>

      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">{title}</h1>
            {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
          </div>
          {children}
          {footer && <div className="text-center text-xs text-muted-foreground">{footer}</div>}
        </div>
      </section>
    </main>
  );
}
