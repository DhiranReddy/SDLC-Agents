"use client";

import { useEffect } from "react";

/**
 * Progressive scroll reveal for elements marked with `data-reveal`.
 * Elements stay fully visible without JS or with reduced motion. Hidden state
 * only uses opacity/transform (styled via Tailwind variants on the element),
 * so no layout shift occurs. Elements already on screen are revealed before
 * `has-reveal` is applied to avoid a flash.
 */
export function RevealObserver() {
  useEffect(() => {
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      !("IntersectionObserver" in window)
    ) {
      return;
    }

    const root = document.documentElement;
    const elements = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    const viewportHeight = window.innerHeight;

    const pending = elements.filter((element) => {
      const rect = element.getBoundingClientRect();
      if (rect.top < viewportHeight && rect.bottom > 0) {
        element.classList.add("is-visible");
        return false;
      }
      return true;
    });

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -30px 0px" },
    );

    root.classList.add("has-reveal");
    pending.forEach((element) => observer.observe(element));

    return () => {
      observer.disconnect();
      root.classList.remove("has-reveal");
    };
  }, []);

  return null;
}
