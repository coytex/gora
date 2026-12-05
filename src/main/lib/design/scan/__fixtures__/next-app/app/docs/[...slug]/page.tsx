export default function Docs({ params }: { params: { slug: string[] } }) {
  return <article>{params.slug.join('/')}</article>
}
