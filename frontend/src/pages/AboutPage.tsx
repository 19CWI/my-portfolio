import { SectionContainer } from '../components/layout/SectionContainer';
import { Card } from '../components/ui/Card';
import { ImageContainer } from '../components/ui/ImageContainer';
import { TabContainer } from '../components/ui/TabContainer';
import { TagList } from '../components/ui/TagList';
import { profile } from '../content/profile';
import { site } from '../content/site';
import { formatDateRange } from '../lib/format';

export function AboutPage() {
  return (
    <>
      <title>{`About | ${site.name}`}</title>
      <h1 className="sr-only">About {site.name}</h1>

      <SectionContainer id="summary" title="Summary">
        <div className="grid items-start gap-8 md:grid-cols-[220px_1fr]">
          <ImageContainer
            src={profile.headshot.src}
            alt={profile.headshot.alt}
            aspectRatio="1"
            priority
            className="mx-auto w-48 rounded-full md:w-full"
          />
          <div className="space-y-4 text-lg leading-relaxed text-slate-700">
            {profile.summary.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
        </div>
      </SectionContainer>

      <SectionContainer id="skills" title="Skills">
        <TabContainer
          label="Skill categories"
          tabs={profile.skills.map((group) => ({
            id: group.category,
            label: group.category,
            content: <TagList items={group.items} label={group.category} />,
          }))}
        />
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
                <ul className="list-disc space-y-1 pl-5 text-slate-700">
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
