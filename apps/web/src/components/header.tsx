import { ModeToggle } from "./mode-toggle";

export default function Header() {
  return (
    <header className="app-header-minimal">
      <div className="app-header-inner">
        <ModeToggle />
      </div>
    </header>
  );
}
