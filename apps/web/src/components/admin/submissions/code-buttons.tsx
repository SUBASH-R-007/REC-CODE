"use client";

import { Copy, Download } from "lucide-react";
import { Button, useToast } from "@recx/design";

/** Copy the code shown on the page, or save it as a file. Both use what is already here: no second read. */
export function CodeButtons({ source, fileName }: { source: string; fileName: string }) {
  const { toast } = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(source);
            toast("Code copied.", "success");
          } catch {
            toast("The browser did not allow copying. Select the code and copy it by hand.", "error");
          }
        }}
      >
        <Copy className="h-3.5 w-3.5" aria-hidden /> Copy
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          const url = URL.createObjectURL(new Blob([source], { type: "text/plain" }));
          const a = document.createElement("a");
          a.href = url;
          a.download = fileName;
          a.click();
          URL.revokeObjectURL(url);
        }}
      >
        <Download className="h-3.5 w-3.5" aria-hidden /> Download
      </Button>
    </div>
  );
}
