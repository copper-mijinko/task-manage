<script>
  import { applicationStub } from "../helpers/application_stub.js";
  import { setContext } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import TaskName from "@features/tasks/components/TaskName.svelte";

  // TaskName が読むのはクリップボードだけ。
  setContext(TREEGRID_APPLICATION, applicationStub());
  let clickCount = $state(0);
</script>

<div
  data-testid="row"
  role="button"
  tabindex="0"
  onclick={() => (clickCount += 1)}
  onkeydown={(e) => {
    if (e.key === "Enter" || e.key === " ") {
      clickCount += 1;
    }
  }}
>
  <TaskName text="Task 1" />
</div>

<p data-testid="count">{clickCount}</p>
