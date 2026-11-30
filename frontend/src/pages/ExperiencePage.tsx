import { PageMeta } from '../components/seo/PageMeta';
import { pageSeo } from '../content/seo';
import { SectionContainer } from '../components/layout/SectionContainer';
import { Card } from '../components/ui/Card';
import { Carousel } from '../components/ui/Carousel';
import { TagList } from '../components/ui/TagList';
import { experience } from '../content/experience';
import { formatDateRange } from '../lib/format';

export function ExperiencePage() {
  return (
    <>
      <PageMeta path="/experience" {...pageSeo['/experience']} />
      <h1 className="mb-8 text-3xl font-semibold tracking-tight sm:text-4xl">Work Experience</h1>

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
                {job.summary && <p className="text-fg-soft">{job.summary}</p>}
                <ul className="list-disc space-y-2 pl-5 text-fg-soft">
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
