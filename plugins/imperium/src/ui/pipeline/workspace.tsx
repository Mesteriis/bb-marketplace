import { IntroduceDialog } from "../projects/introduce-dialog.tsx";
import { projectsT } from "../projects/server-badge.tsx";
import { ForecastClock } from "./forecast-feed.tsx";
import { AnswerScope } from "./answer-state.ts";
import { Prompts } from "./start-field.tsx";
import { ProjectBoard } from "./project-board.tsx";
import { HeaderActions } from "./header-slot.tsx";
import { readWithin } from "./live.ts";
import { CurrentPlace } from "./place.ts";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { words as w, errors, chart, missingProfile, groupWords } from "../i18n/ru/pipeline.ts";
import { repoRefusalText } from "../i18n/ru/repo-refusal.ts";
import type { ProjectsPort } from "../ports.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import type { Answer, PipelinePort, ProjectGroup } from "./port.ts";
import { command } from "./manage-menu.tsx";
import { useRuns } from "./use-runs.ts";
import { Board } from "./board.tsx";
import { List } from "./list.tsx";
import { Create, CreateNewProject } from "./create.tsx";
import { style } from "./style.ts";

export const RunCreation = createContext(0);

const ideasFailure = (step: unknown): string => {
  switch (step) {
    case "settings": return "Укажите абсолютный путь к каталогу «Идеи» в настройках Империума.";
    case "directory": return "Не удалось создать каталог «Идеи». Проверьте путь и права на запись.";
    case "git": return "Не удалось подготовить Git в каталоге «Идеи». Проверьте каталог и установку Git.";
    case "bb_project": return "Не удалось зарегистрировать проект «Идеи» в BB. Проверьте подключение и повторите.";
    default: return "Не удалось подготовить привязку проекта «Идеи». Повторите.";
  }
};

const handoffFailure: Record<string, string> = {
  result: "Не удалось прочитать или записать итог обсуждения.",
  directory: "Не удалось подготовить каталог продукта. Проверьте путь и занятость каталога.",
  git: "Не удалось подготовить Git продукта.",
  bb_project: "Не удалось зарегистрировать проект продукта в BB. Повторите после восстановления связи.",
  binding: "Не удалось подготовить привязку продукта.",
  development: "Не удалось запустить «Разработку». Проверьте её конвейер и профили исполнителей.",
  decision: "Другой выбор уже подготовлен или выполняется.",
};

function problemText(problem: Extract<Answer, { ok: false }> | undefined): string | undefined {
  if (problem === undefined) return undefined;
  if (problem.code === "result_shown_changed" && problem.params?.productChoice === 1) return "Вопрос устарел. Окно обновляется.";
  if (problem.code === "ideas_path_taken") return `Каталог «${problem.params?.path ?? ""}» уже занят. Измените путь в настройках Империума.`;
  if (problem.code === "ideas_unavailable") return ideasFailure(problem.params?.step);
  if (problem.code === "handoff_failed") return handoffFailure[String(problem.params?.step)] ?? "Не удалось передать решение в разработку.";
  if (problem.code === "profile_unavailable") return missingProfile(problem.params);
  const git = repoRefusalText(problem.params?.reason, problem.params);
  if (git !== undefined) return git;
  const files = problem.params?.files;
  return (errors[problem.code] ?? errors.fallback) + (Array.isArray(files) ? " " + files.join(", ") : "");
}

function UnavailableGroup({ reason, all, newProject }: { reason: string; all?: () => void; newProject: ReactNode }) {
  return <>
    <p role="status">{reason} <button type="button" onClick={all}>{groupWords.all}</button></p>
    <div className="if-tools">{newProject}</div>
  </>;
}

export function Workspace({
  port,
  project,
  group,
  groupProblem,
  all,
  projects,
  openProjectDetails,
  useThread,
}: {
  port: PipelinePort;
  project: string | null;
  group?: ProjectGroup;
  groupProblem?: string;
  all?: () => void;
  projects?: ProjectsPort;
  openProjectDetails?: (id: string) => void;
  useThread?: UseExecutorThread;
}) {
  const [list, setList] = useState(false);
  const ui = useRuns(port, project, list, group, groupProblem !== undefined);
  const noProjects = group?.projectIds.length === 0;
  const [introducing, setIntroducing] = useState(false);
  const [creating, setCreating] = useState(!!ui.place.creation);
  const [newProject, setNewProject] = useState(!!ui.place.newProject);
  const [ideas, showIdeas] = useState<Awaited<ReturnType<NonNullable<ProjectsPort["ideas"]>>>>();
  useEffect(() => {
    let current = true;
    projects?.ideas?.().then((data) => { if (current) showIdeas(data); })
      .catch(() => { if (current) showIdeas({ path: null, pipelineIds: [] }); });
    return () => { current = false; };
  }, [projects, newProject, ui.pipes]);
  const active = ui.pipes.filter((p) => p.state === "active");
  const regular = active.filter((p) => !ideas?.pipelineIds.includes(p.pipelineId));
  const openNewProject = () => { ui.clear(); setNewProject(true); };
  const dismissNewProject = () => {
    if (ui.busy) return;
    delete ui.place.newProject;
    setNewProject(false);
    ui.clear();
  };
  function create(value: boolean) {
    if (!value) delete ui.place.creation;
    setCreating(value);
  }
  const request = useContext(RunCreation);
  const seen = useRef(request);
  useEffect(() => {
    if (seen.current === request) return;
    seen.current = request;
    ui.clear();
    if (!noProjects) create(true);
  }, [request, noProjects]);
  const pending = useRef(false);
  const [reading, read] = useState(false);
  const [lost, fail] = useState(false);
  async function resume(id: string) {
    if (pending.current || ui.busy) return;
    pending.current = true;
    read(true);
    fail(false);
    try {
      const data = await readWithin(port.run(id));
      if (data.run.state === "paused") return await ui.send(command(data, "resume"));
      else ui.reload();
    } catch {
      fail(true);
    } finally {
      pending.current = false;
      read(false);
    }
  }
  const error = problemText(ui.error);
  const newProjectButton = projects?.ideas
    ? <button disabled={ui.busy || reading} onClick={openNewProject}>Новый проект</button> : undefined;
  const addExisting = projects?.introduce
    ? <button type="button" disabled={ui.busy || reading} onClick={(event) => { event.currentTarget.focus(); setIntroducing(true); }}>{projectsT("projects.introduce.open")}</button> : undefined;
  return (
    <div ref={ui.anchor} className="ip">
      <AnswerScope.Provider value={{ port, busy: ui.busy, send: ui.send }}>
      <Prompts.Provider value={ui.prompts}>
      <ForecastClock.Provider value={ui.forecastClock}>
      <CurrentPlace.Provider value={ui.place}>
      <style>{style}</style>
      {introducing && projects && <IntroduceDialog port={projects} onClose={() => setIntroducing(false)} onAnswer={ui.reload} />}
      {groupProblem && <HeaderActions><button type="button" disabled>＋ {w.create}</button></HeaderActions>}
      {ui.boardFailed && !ui.id && !list && (
        <p role="alert">{w.cardsFailed} <button onClick={ui.reload}>{w.retry}</button></p>
      )}
      {ui.author && (
        <p role="status">
          {chart.author} · {ui.author}. {chart.hooks}
        </p>
      )}
      {ui.catalogFailed && !creating && !ui.failed && (
        <p role="alert">
          {w.offline}. {w.catalogFailed} <button onClick={ui.reload}>{w.retry}</button>
        </p>
      )}
      {(lost || ui.failed) && (
        <p role="alert">
          {w.offline}{" "}
          <button
            onClick={() => {
              fail(false);
              ui.reload();
            }}
          >
            {w.retry}
          </button>
        </p>
      )}
      {error && !creating && !newProject && (
        <p role="alert">
          {error}{" "}
          <button
            onClick={() => {
              ui.clear();
              ui.reload();
            }}
          >
            {w.close}
          </button>
        </p>
      )}
      {groupProblem && !ui.globalRun ? (
        <UnavailableGroup reason={groupProblem} all={all} newProject={<>{newProjectButton}{addExisting}</>} />
      ) : ui.id ? (
        ui.excluded ? (
          <p role="status">{groupWords.removedRun} <button onClick={() => ui.open()}>{w.all}</button></p>
        ) : ui.snapshot ? (
          <Board
            reload={ui.reload}
            retryChoiceRead={ui.retryChoiceRead}
            roleAttempt={port.roleAttempt}
            reviewFindings={port.reviewFindings}
            deletion={port.deletion}
            commit={port.commit}
            liveShot={port.liveShot}
            key={ui.id}
            data={ui.snapshot}
            stale={lost || ui.failed}
            useThread={useThread}
            busy={ui.busy}
            error={error}
            send={ui.send}
            back={() => ui.open()}
            openRun={ui.open}
            openProjectDetails={openProjectDetails}
          />
        ) : (
          <button onClick={() => ui.open()}>
            {w.all}{!ui.failed && " · " + w.loading}
          </button>
        )
      ) : ui.board && !list ? (
        <ProjectBoard port={port} useThread={useThread} project={project} group={group} all={all} projects={projects} data={ui.board} open={(id,card,question,requirement)=>ui.open(id,card,question,false,requirement)} busy={ui.busy || reading}
          resume={resume}
          pipes={ui.catalogFailed ? [] : regular}
          send={ui.send} error={error} list={() => setList(true)} catalogFailed={ui.catalogFailed}
          newProject={newProjectButton} addExisting={addExisting}
          create={() => { ui.clear(); create(true); }} />
      ) : ui.runs ? (
        <>
        {port.cards && <button onClick={() => { setList(false); ui.reload(); }}>{w.projectBoard}</button>}
        <List
          rows={ui.runs}
          pipes={ui.pipes}
          groupName={group?.name}
          deletionScope={group ? { projectIds: group.projectIds } : project ? { projectId: project } : {}}
          reload={ui.reload}
          busy={ui.busy || reading}
          open={ui.open}
          port={port} send={ui.send} useThread={useThread}
          catalogFailed={ui.catalogFailed || noProjects}
          newProject={<>{newProjectButton}{addExisting}</>}
          create={() => {
            ui.clear();
            create(true);
          }}
        />
        </>
      ) : (
        !ui.failed && w.loading
      )}
      {newProject && (
        <CreateNewProject
          path={ideas?.path}
          pipes={active.filter((p) => ideas?.pipelineIds.includes(p.pipelineId))}
          busy={ui.busy}
          error={error}
          close={dismissNewProject}
          send={async (draft) => {
            const answer = await ui.send(draft);
            if (answer) {
              delete ui.place.newProject;
              setNewProject(false);
              ui.open(answer.id, undefined, false, true);
            }
          }}
        />
      )}
      {creating && !newProject && !groupProblem && (
        <Create
          loading={ui.catalogLoading && !ui.failed}
          offline={ui.failed}
          retryCatalog={ui.failed || ui.catalogFailed ? ui.reload : undefined}
          builtin={ui.builtin}
          builtinGaps={ui.builtinGaps}
          project={project}
          projectIds={group?.projectIds}
          projects={projects}
          busy={ui.busy}
          error={error}
          pipes={regular}
          close={() => {
            if (!ui.busy) {
              create(false);
              ui.clear();
            }
          }}
          send={async (draft) => {
            const answer = await ui.send(draft);
            if (answer) {
              create(false);
              ui.open(answer.id);
              if (draft.scope.project) localStorage.setItem("imperium.run.project", draft.scope.project);
            }
          }}
        />
      )}
      </CurrentPlace.Provider>
      </ForecastClock.Provider>
      </Prompts.Provider>
      </AnswerScope.Provider>
    </div>
  );
}
