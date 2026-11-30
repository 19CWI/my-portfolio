import { PageMeta } from '../components/seo/PageMeta';
import { pageSeo } from '../content/seo';
import { SectionContainer } from '../components/layout/SectionContainer';
import { Card } from '../components/ui/Card';
import { Carousel } from '../components/ui/Carousel';
import { TagList } from '../components/ui/TagList';
import { projects } from '../content/projects';

export function ProjectsPage() {
  return (
    <>
      <PageMeta path="/projects" {...pageSeo['/projects']} />
      <h1 className="mb-8 text-3xl font-semibold tracking-tight sm:text-4xl">Personal Projects</h1>

      {projects.map((project) => (
        <SectionContainer
          key={project.id}
          id={project.id}
          title={project.name}
          subtitle={project.tagline}
        >
          <Card
            footer={
              project.links.length > 0 && (
                <ul className="flex gap-4 text-sm">
                  {project.links.map((link) => (
                    <li key={link.href}>
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-accent underline underline-offset-4 hover:text-accent-hover"
                      >
                        {link.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )
            }
          >
            <div className={project.images.length > 0 ? 'grid gap-6 lg:grid-cols-2' : undefined}>
              <div className="space-y-4">
                <p className="text-fg-soft">{project.description}</p>
                <ul className="list-disc space-y-2 pl-5 text-fg-soft">
                  {project.highlights.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
                <TagList items={project.technologies} label="Technologies" />
              </div>
              <Carousel images={project.images} label={`${project.name} images`} />
            </div>
          </Card>
        </SectionContainer>
      ))}
    </>
  );
}
