import { SectionContainer } from '../components/layout/SectionContainer';
import { Card } from '../components/ui/Card';
import { Carousel } from '../components/ui/Carousel';
import { TagList } from '../components/ui/TagList';
import { experience } from '../content/experience';
import { site } from '../content/site';
import { formatDateRange } from '../lib/format';

export function ExperiencePage() {
  return (
    <>
      <title>{`Experience | ${site.name}`}</title>
      <h1 className="mb-6 text-3xl font-bold tracking-tight">Work Experience</h1>

      {experience.map((job) => (
        <SectionContainer
          key={job.id}
          id={job.id}
          title={job.company}
          subtitle={[job.role, job.location].filter(Boolean).join(' · ')}
        >
          <Card meta={formatDateRange(job.start, job.end)} title={job.role}>
            <div className={job.images.length > 0 ? 'grid gap-6 lg:grid-cols-2' : undefined}>
              <div className="space-y-4">
                {job.summary && <p className="text-slate-700">{job.summary}</p>}
                <ul className="list-disc space-y-2 pl-5 text-slate-700">
                  {job.contributions.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                <TagList items={job.technologies} label="Technologies" />
              </div>
              <Carousel images={job.images} label={`${job.company} images`} />
            </div>
          </Card>
        </SectionContainer>
      ))}
    </>
  );
}
