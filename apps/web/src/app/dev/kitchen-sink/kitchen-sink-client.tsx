"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Bell, Building2, MoreHorizontal, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";

import { ThemeToggle } from "@/components/theme-toggle";
import { StatusBadge } from "@/components/status-badge";
import {
  EmptyState,
  ErrorState,
  ForbiddenState,
  LoadingState,
  ModuleLockedState,
} from "@/components/states";

const STATUS_EXAMPLES = ["present", "late", "half_day", "absent", "leave"];

const EMPLOYEES = [
  { name: "Asha Rao", designation: "Loom Operator", status: "present" },
  { name: "Vikram Shah", designation: "Line Supervisor", status: "late" },
  { name: "Priya Nair", designation: "QC Inspector", status: "absent" },
  { name: "Rahul Mehta", designation: "Machine Operator", status: "leave" },
];

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold text-muted-foreground">{title}</h3>
      {children}
    </div>
  );
}

export function KitchenSinkClient() {
  const [errorRetries, setErrorRetries] = useState(0);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-8 p-6 pb-24 sm:p-10">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Kitchen sink</h1>
          <p className="text-sm text-muted-foreground">
            Dev-only reference for every shadcn component and the five page states, light
            and dark. Not part of the product — gated behind NODE_ENV in production.
          </p>
        </div>
        <ThemeToggle />
      </div>

      <Tabs defaultValue="components">
        <TabsList>
          <TabsTrigger value="components">Components</TabsTrigger>
          <TabsTrigger value="states">States</TabsTrigger>
        </TabsList>

        <TabsContent value="components" className="flex flex-col gap-8 pt-6">
          <Section title="Buttons">
            <div className="flex flex-wrap items-center gap-2">
              <Button>Default</Button>
              <Button variant="outline">Outline</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="destructive">Destructive</Button>
              <Button variant="link">Link</Button>
              <Button size="sm">Small</Button>
              <Button size="lg">Large</Button>
              <Button size="icon" aria-label="Add">
                <Plus />
              </Button>
            </div>
          </Section>

          <Section title="Badges & status colours">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>Default</Badge>
              <Badge variant="secondary">Secondary</Badge>
              <Badge variant="outline">Outline</Badge>
              <Badge variant="destructive">Destructive</Badge>
              {STATUS_EXAMPLES.map((status) => (
                <StatusBadge key={status} status={status} label={status.replace("_", " ")} />
              ))}
            </div>
          </Section>

          <Section title="Card">
            <Card className="max-w-sm">
              <CardHeader>
                <CardTitle>Acme Textiles</CardTitle>
                <CardDescription>Tenant overview</CardDescription>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                18 active employees across 3 departments.
              </CardContent>
              <CardFooter>
                <Button size="sm" variant="outline">
                  Manage
                </Button>
              </CardFooter>
            </Card>
          </Section>

          <Section title="Table">
            <div className="overflow-hidden rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Designation</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {EMPLOYEES.map((row) => (
                    <TableRow key={row.name}>
                      <TableCell className="font-medium">{row.name}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {row.designation}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={row.status} label={row.status.replace("_", " ")} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </Section>

          <Section title="Dialog, alert dialog & sheet">
            <div className="flex flex-wrap gap-2">
              <Dialog>
                <DialogTrigger render={<Button variant="outline" />}>
                  Open dialog
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Edit shift</DialogTitle>
                    <DialogDescription>
                      Update the default shift timing for this department.
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
                    <Button>Save</Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>

              <AlertDialog>
                <AlertDialogTrigger render={<Button variant="destructive" />}>
                  Delete employee
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove this employee?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This cannot be undone. Attendance and leave history are kept for
                      audit purposes.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction>Remove</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>

              <Sheet>
                <SheetTrigger render={<Button variant="outline" />}>
                  Open sheet
                </SheetTrigger>
                <SheetContent>
                  <SheetHeader>
                    <SheetTitle>Employee detail</SheetTitle>
                    <SheetDescription>Quick view, editable from the full page.</SheetDescription>
                  </SheetHeader>
                  <SheetFooter>
                    <Button>Close</Button>
                  </SheetFooter>
                </SheetContent>
              </Sheet>
            </div>
          </Section>

          <Section title="Form controls">
            <div className="flex max-w-sm flex-col gap-3">
              <Input placeholder="Search employees..." />
              <Select defaultValue="core_hr">
                <SelectTrigger>
                  <SelectValue placeholder="Module" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="core_hr">Core HR</SelectItem>
                  <SelectItem value="attendance">Attendance</SelectItem>
                  <SelectItem value="ess">Self-service</SelectItem>
                  <SelectItem value="reports">Reports</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </Section>

          <Section title="Dropdown, avatar & tooltip">
            <div className="flex flex-wrap items-center gap-4">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="outline" size="icon" aria-label="More actions" />}
                >
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuLabel>Actions</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem>View profile</DropdownMenuItem>
                  <DropdownMenuItem>Edit</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive">Deactivate</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Avatar>
                <AvatarFallback>AR</AvatarFallback>
              </Avatar>

              <Tooltip>
                <TooltipTrigger
                  render={<Button variant="ghost" size="icon" aria-label="Notifications" />}
                >
                  <Bell />
                </TooltipTrigger>
                <TooltipContent>3 unread notifications</TooltipContent>
              </Tooltip>

              <Button variant="outline" onClick={() => toast.success("Shift updated")}>
                Success toast
              </Button>
              <Button variant="outline" onClick={() => toast.error("Could not save shift")}>
                Error toast
              </Button>
              <Button variant="outline" onClick={() => toast.info("Sync in progress")}>
                Info toast
              </Button>
            </div>
          </Section>

          <Section title="Skeleton">
            <div className="flex max-w-sm flex-col gap-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-24 w-full" />
            </div>
          </Section>
        </TabsContent>

        <TabsContent value="states" className="flex flex-col gap-8 pt-6">
          <Section title="LoadingState — rows">
            <LoadingState variant="rows" count={4} />
          </Section>

          <Section title="LoadingState — cards">
            <LoadingState variant="cards" count={4} />
          </Section>

          <Section title="EmptyState">
            <EmptyState
              icon={Building2}
              title="No departments yet"
              description="Create your first department to start assigning employees."
              action={{ label: "Add department", onClick: () => toast("Add department clicked") }}
            />
          </Section>

          <Section title="ErrorState">
            <ErrorState
              message="Could not load employees. Check your connection and try again."
              onRetry={() => {
                setErrorRetries((n) => n + 1);
                toast(`Retried ${errorRetries + 1} time(s)`);
              }}
            />
          </Section>

          <Section title="ModuleLockedState">
            <ModuleLockedState />
          </Section>

          <Section title="ForbiddenState — role denial">
            <ForbiddenState variant="role" />
          </Section>

          <Section title="ForbiddenState — Platform Admin">
            <ForbiddenState variant="platform-admin" />
          </Section>
        </TabsContent>
      </Tabs>
    </div>
  );
}
