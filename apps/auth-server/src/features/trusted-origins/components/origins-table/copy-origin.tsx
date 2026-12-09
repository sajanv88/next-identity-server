"use client";

import { CopyIcon } from "@nuvui/icons";
import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@nuvui/react";
import { useRef } from "react";
import { copyWithToast } from "@/shared/ui/copyable-value/copy-text";

/**
 * An origin on one line, cut short with an ellipsis when the column is narrow (a phone), and a
 * button that copies the whole of it. The whole origin is still the text (selection, screen
 * readers) and the tooltip on hover.
 */
export function CopyOrigin({ origin }: { origin: string }) {
  const codeRef = useRef<HTMLElement>(null);
  return (
    <>
      <code ref={codeRef} className="origins-table__value" title={origin}>
        {origin}
      </code>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            intent="ghost"
            size="sm"
            className="origins-table__copy"
            aria-label={`Copy ${origin}`}
            onClick={() => copyWithToast(origin, "Origin", codeRef.current)}
          >
            <CopyIcon size={16} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Copy</TooltipContent>
      </Tooltip>
    </>
  );
}
