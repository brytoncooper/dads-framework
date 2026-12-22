import type * as React from "react";

import { Button, cn } from "../../../elements/index.js";

/**
 * A text-only button for the table's dense rows of controls (toolbar, popover
 * footers), where a filled or bordered one would outweigh the data. It keeps
 * the shared button's size, focus ring, and disabled treatment.
 */
export function QuietButton({ className, ...props }: Omit<React.ComponentProps<typeof Button>, "variant">) {
  return (
    <Button
      {...props}
      variant="secondary"
      className={cn(
        "bg-transparent text-muted-foreground hover:bg-transparent hover:text-primary focus-visible:text-primary",
        className,
      )}
    />
  );
}
