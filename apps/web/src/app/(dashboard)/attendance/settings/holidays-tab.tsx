"use client";

import { useState } from "react";
import { AlertTriangle, CalendarPlus, Copy, Download, FileDown, Upload } from "lucide-react";
import type { HolidayCalendarListResponse, HolidayCalendarSummary } from "@hrms/shared";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { holidayYearOptions } from "@/lib/holiday-format";
import { CalendarDetail } from "./calendar-detail";
import { CopyCalendarDialog, CreateCalendarDialog, ExportCalendarDialog, ImportCalendarDialog } from "./calendar-dialogs";
import { downloadHolidayCsv, holidayExportPath, holidayTemplatePath } from "./holiday-files";
import { EligibilityCard } from "./eligibility-card";
import type { HolidayOptions } from "./holiday-types";

export function HolidaysTab({ canConfigurePolicies }: { canConfigurePolicies: boolean }) {
  const options = useApiResource<HolidayOptions>("/api/holidays/options");
  const today = options.data?.today ?? null;
  const [year, setYear] = useState<number | null>(null);
  const shownYear = year ?? (today ? Number(today.slice(0, 4)) + 1 : null);

  if (options.failure?.kind === "forbidden") return <ForbiddenState />;
  if (options.failure) return <ErrorState message={options.failure.message} onRetry={options.reload} />;
  if (!options.data || shownYear === null) return <LoadingState />;

  return (
    <div className="flex flex-col gap-6">
      <YearCalendars key={shownYear} year={shownYear} years={holidayYearOptions(options.data.today)} onYear={setYear} options={options.data} />
      <EligibilityCard options={options.data} canConfigure={canConfigurePolicies} />
    </div>
  );
}

function YearCalendars({ year, years, onYear, options }: { year: number; years: number[]; onYear: (year: number) => void; options: HolidayOptions }) {
  const list = useApiResource<HolidayCalendarListResponse>(`/api/holidays/calendars?year=${year}`);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copying, setCopying] = useState<HolidayCalendarSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [openImport, setOpenImport] = useState(false);

  if (selected) {
    return (
      <CalendarDetail
        calendarId={selected}
        options={options}
        openImport={openImport}
        onBack={() => {
          setSelected(null);
          setOpenImport(false);
          list.reload();
        }}
      />
    );
  }

  const items = list.data?.items ?? [];
  const exportCalendar = (calendar: HolidayCalendarSummary) => downloadHolidayCsv(holidayExportPath(calendar.id), `${calendar.name} exported`);

  return (
    <section className="flex flex-col gap-4" aria-labelledby="holiday-calendars-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1.5">
          <h2 id="holiday-calendars-heading" className="text-lg font-semibold">
            Holiday calendars
          </h2>
          <label htmlFor="holiday-year" className="sr-only">
            Year
          </label>
          <select
            id="holiday-year"
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={year}
            onChange={(event) => onYear(Number(event.target.value))}
          >
            {(years.includes(year) ? years : [...years, year].sort()).map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setCreating(true)}>
            <CalendarPlus /> New calendar
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" />}>
              <FileDown /> Download template
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void downloadHolidayCsv(holidayTemplatePath(year, "blank"), `Blank template for ${year} downloaded`)}>
                Blank template
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void downloadHolidayCsv(holidayTemplatePath(year, "sample"), `Illustrative sample for ${year} downloaded`)}>
                Sample CSV (illustrative)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" onClick={() => setImporting(true)} disabled={!list.data}>
            <Upload /> Import calendar
          </Button>
          <Button variant="outline" onClick={() => setExporting(true)} disabled={items.length === 0} title={items.length === 0 ? `No calendars for ${year} to export` : undefined}>
            <Download /> Export calendar
          </Button>
        </div>
      </div>

      {list.failure?.kind === "forbidden" && <ForbiddenState />}
      {list.failure?.kind === "error" && <ErrorState message={list.failure.message} onRetry={list.reload} />}
      {!list.data && !list.failure && <LoadingState />}
      {list.data && <CoverageWarnings data={list.data} />}
      {list.data && list.data.items.length === 0 && (
        <EmptyState
          icon={CalendarPlus}
          title={`No holiday calendars for ${year}`}
          description="Create one, or copy last year's and adjust its dates. Nobody has holidays until a calendar is published."
          action={{ label: "New calendar", onClick: () => setCreating(true) }}
        />
      )}
      {list.data && list.data.items.length > 0 && (
        <Card className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Calendar</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Applies to</TableHead>
                <TableHead className="text-right">Mandatory</TableHead>
                <TableHead className="text-right">Optional</TableHead>
                <TableHead className="text-right">Allowance</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.map((calendar) => (
                <TableRow key={calendar.id}>
                  <TableCell className="font-medium">
                    <button type="button" className="text-left underline-offset-4 hover:underline focus-visible:underline" onClick={() => setSelected(calendar.id)}>
                      {calendar.name}
                    </button>
                  </TableCell>
                  <TableCell>
                    <Badge variant={calendar.status === "published" ? "default" : "outline"}>{calendar.status === "published" ? "Published" : "Draft"}</Badge>
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal">
                    {[...(calendar.isDefault ? ["Company default"] : []), ...calendar.branches.map((b) => b.name)].join(", ") || (
                      <span className="text-muted-foreground">Not assigned</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{calendar.mandatoryCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{calendar.optionalCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{calendar.optionalAllowance}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => setSelected(calendar.id)}>
                        Open
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setCopying(calendar)} aria-label={`Copy ${calendar.name} to another year`}>
                        <Copy /> Copy
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void exportCalendar(calendar)} aria-label={`Export ${calendar.name} as CSV`}>
                        <Download /> Export
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {creating && (
        <CreateCalendarDialog
          year={year}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setSelected(id);
          }}
        />
      )}
      {importing && (
        <ImportCalendarDialog
          year={year}
          drafts={items.filter((c) => c.status === "draft")}
          onClose={() => setImporting(false)}
          onChosen={(id) => {
            setImporting(false);
            setOpenImport(true);
            setSelected(id);
          }}
        />
      )}
      {exporting && <ExportCalendarDialog calendars={items} onClose={() => setExporting(false)} onExport={exportCalendar} />}
      {copying && (
        <CopyCalendarDialog
          source={copying}
          onClose={() => setCopying(null)}
          onCopied={(id) => {
            setCopying(null);
            setSelected(id);
          }}
        />
      )}
    </section>
  );
}

function CoverageWarnings({ data }: { data: HolidayCalendarListResponse }) {
  const { coverage, items } = data;
  if (items.length === 0 || (coverage.defaultCoversYear && coverage.uncoveredBranches.length === 0)) return null;
  return (
    <div role="status" className="flex gap-3 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <div className="space-y-1">
        {!coverage.defaultCoversYear && <p>No published company default covers all of {data.year}. Branches without a calendar of their own fall back to nothing on those days.</p>}
        {coverage.uncoveredBranches.length > 0 && (
          <p>
            Without a published calendar on some days of {data.year}: {coverage.uncoveredBranches.map((b) => b.name).join(", ")}.
          </p>
        )}
      </div>
    </div>
  );
}
