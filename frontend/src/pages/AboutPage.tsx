import { PageMeta } from '../components/seo/PageMeta';
import { PersonJsonLd } from '../components/seo/PersonJsonLd';
import { pageSeo } from '../content/seo';
import { SectionContainer } from '../components/layout/SectionContainer';
import { Card } from '../components/ui/Card';
import { GridContainer } from '../components/ui/GridContainer';
import { ImageContainer } from '../components/ui/ImageContainer';
import { TagList } from '../components/ui/TagList';
import { profile } from '../content/profile';
import { site } from '../content/site';
import { formatDateRange } from '../lib/format';

export function AboutPage() {
  return (
    <>
      <PageMeta path="/about" type="profile" {...pageSeo['/about']} />
      <PersonJsonLd />
      <h1 className="sr-only">About {site.name}</h1>

      <SectionContainer id="summary" title="Summary">
        <div className="grid items-start gap-8 md:grid-cols-[220px_1fr]">
          <ImageContainer
            src={profile.headshot.src}
            alt={profile.headshot.alt}
            aspectRatio="1"
            sizes="(min-width: 768px) 220px, 12rem"
            priority
            className="mx-auto w-48 rounded-full md:w-full"
          />
          <div className="space-y-4 text-lg leading-relaxed text-fg-soft">
            {profile.summary.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
        </div>
      </SectionContainer>

      <SectionContainer id="skills" title="Skills">
        <GridContainer columns={3}>
          {profile.skills.map((group) => (
            <Card key={group.category} title={group.category} className="sm:p-6">
              <TagList items={group.items} label={group.category} />
            </Card>
          ))}
        </GridContainer>
      </SectionContainer>

      <SectionContainer id="education" title="Education">
        <div className="grid gap-4">
          {profile.education.map((edu) => (
            <Card
              key={edu.id}
              title={edu.institution}
              subtitle={edu.credential}
              meta={formatDateRange(edu.start, edu.end)}
            >
              {edu.details && (
                <ul className="list-disc space-y-1 pl-5 text-fg-soft">
                  {edu.details.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              )}
            </Card>
          ))}
        </div>
      </SectionContainer>

      <SectionContainer id="interests" title="Interests">
        <TagList items={profile.interests} label="Interests" />
      </SectionContainer>
    </>
  );
}
