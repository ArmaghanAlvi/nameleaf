import Link from "next/link";

const item =
  "flex min-h-11 items-center text-mute underline hover:text-name-ink";

// On every page (root layout): sources credit, legal pages, contact.
export function SiteFooter() {
  return (
    <footer
      data-move="footer"
      className="relative border-t border-line font-sans"
    >
      <nav
        aria-label="Footer"
        className="mx-auto box-content flex max-w-[1280px] flex-wrap gap-x-7 px-[clamp(20px,3vw,40px)] py-2.5 text-base"
      >
        <Link href="/sources" className={item}>
          Sources
        </Link>
        <Link href="/privacy" className={item}>
          Privacy
        </Link>
        <Link href="/terms" className={item}>
          Terms
        </Link>
        <a href="mailto:contact@nameleaf.app" className={item}>
          contact@nameleaf.app
        </a>
      </nav>
    </footer>
  );
}
