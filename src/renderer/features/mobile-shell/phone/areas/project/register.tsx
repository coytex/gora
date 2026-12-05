import { lazy, Suspense, type ComponentType } from "react"
import "./project-frame.css"
import { registerPhoneProjectFrame, registerPhoneSegment, type PhoneProjectFrameProps, type PhoneSegmentProps } from "../../phone-registry"

// Area «project»: the project screen's header and its segments (Задачи, Превью, Изменения, Проект) mounting the dock's panels full screen.
// Every component loads on first use: the panels pull in the git, diff, terminal and preview code, which a phone that never opens a
// project screen does not need (and which would otherwise load with the shell).
const Frame = lazy(() => import("./project-frame").then((m) => ({ default: m.ProjectFrame })))
const Tasks = lazy(() => import("./tasks-segment").then((m) => ({ default: m.TasksSegment })))
const Preview = lazy(() => import("./panel-segments").then((m) => ({ default: m.PreviewSegment })))
const Changes = lazy(() => import("./panel-segments").then((m) => ({ default: m.ChangesSegment })))
const Project = lazy(() => import("./project-segment").then((m) => ({ default: m.ProjectSegment })))

const Wait = () => <div className="gora-pjb" data-loading="" />
const segment = (Body: ComponentType<PhoneSegmentProps>) => function PhoneProjectSegment(props: PhoneSegmentProps) {
  return <Suspense fallback={<Wait />}><Body {...props} /></Suspense>
}
function PhoneProjectFrame(props: PhoneProjectFrameProps) {
  return <Suspense fallback={<div className="gora-pjf" data-loading="" style={{ minHeight: 104 }} />}><Frame {...props} /></Suspense>
}

registerPhoneProjectFrame(PhoneProjectFrame)
registerPhoneSegment("tasks", segment(Tasks))
registerPhoneSegment("preview", segment(Preview))
registerPhoneSegment("changes", segment(Changes))
registerPhoneSegment("project", segment(Project))
