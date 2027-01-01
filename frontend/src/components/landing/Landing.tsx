"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type ReactNode } from "react";
import { SearchBox } from "@/components/search/SearchBox";
import { setPendingSearch } from "@/features/generator/pending-search";
import type { SenseOption } from "@/lib/api/explore";
import { ExampleChain } from "./ExampleChain";
import { ExampleTree } from "./ExampleTree";
import styles from "./landing.module.css";
import { useExampleCycle } from "./useExampleCycle";

/** The tree, the search box and the example row. `children` is the heading. */
export function Landing({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [leaving, startLeaving] = useTransition();
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const { example, letters } = useExampleCycle(
    rootRef,
    focused || value !== ""
  );

  function handlePick(option: SenseOption) {
    if (leaving) return;
    // In memory only: the word never goes in the address.
    setPendingSearch({ word: value, option });
    startLeaving(() => router.push("/generate"));
  }

  return (
    <main ref={rootRef} className="relative">
      <section className="flex flex-col items-center px-5">
        <div className="-mt-1.5 w-full max-w-[1320px]">
          <ExampleTree shape="wide" example={example} className={styles.wide} />
          <ExampleTree
            shape="narrow"
            example={example}
            className={styles.narrow}
          />
        </div>
        {/* Above what follows, so the meaning list can open over it. */}
        <div className="relative z-10 flex w-full justify-center">
          <SearchBox
            variant="landing"
            value={value}
            onValueChange={setValue}
            onPick={handlePick}
            busy={leaving}
            onFocusChange={setFocused}
            overlay={
              value === "" ? (
                <>
                  <span>{example.word.slice(0, letters)}</span>
                  {!focused && (
                    <span
                      className={`ml-0.5 inline-block h-8 w-0.5 bg-ink ${
                        letters === example.word.length ? styles.blink : ""
                      }`}
                    />
                  )}
                </>
              ) : undefined
            }
          />
        </div>
        {children}
      </section>

      <section
        aria-label="One search, step by step"
        className="mx-auto box-content max-w-[1160px] px-[clamp(20px,3vw,40px)] pt-[52px] pb-10"
      >
        <div className="mx-auto mb-[30px] h-0.5 w-[180px] bg-gold" />
        <ExampleChain chain={example.chain} />
      </section>
    </main>
  );
}
