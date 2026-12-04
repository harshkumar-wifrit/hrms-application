import { ModuleCode } from "@hrms/shared";

const defaultModule: ModuleCode = ModuleCode.CoreHr;

export default function Home() {
  return (
    <main className="flex-1 flex items-center justify-center">
      <h1 className="text-2xl font-semibold" data-default-module={defaultModule}>
        HRMS
      </h1>
    </main>
  );
}
