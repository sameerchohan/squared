"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Alert, Button } from "@/components/ui";
import { api } from "@/lib/client";

/** Joins as soon as the page has loaded, then goes to the group. */
export function JoinNow({ code, groupName }: { code: string; groupName: string }) {
  const router = useRouter();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Once per page load, even under React's double-run in development.
    if (started.current) return;
    started.current = true;
    api<{ groupId: string; alreadyMember: boolean }>(`/api/join/${code}`, { method: "POST" })
      .then(({ groupId, alreadyMember }) => router.replace(`/groups/${groupId}${alreadyMember ? "" : "?joined=1"}`))
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't join the group."));
  }, [code, router]);

  if (error) {
    return (
      <div className="mt-6 flex flex-col gap-3 text-left">
        <Alert>{error}</Alert>
        <Button variant="secondary" onClick={() => router.push("/")}>
          Go to your groups
        </Button>
      </div>
    );
  }
  return (
    <p role="status" className="mt-6 text-[14px] text-[var(--text-muted)]">
      Joining {groupName}…
    </p>
  );
}
