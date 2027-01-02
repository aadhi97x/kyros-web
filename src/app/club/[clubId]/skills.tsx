import { SKILLS } from '@/domain/player/reports';

const WORDS = ['Starting', 'Developing', 'Good', 'Very good', 'Excellent'];

export function SkillFields() {
  return (
    <fieldset>
      <legend className="label">Ratings</legend>
      <div className="grid gap-3 sm:grid-cols-4">
        {SKILLS.map((skill) => (
          <label key={skill} className="text-sm">
            {skill}
            <select name={`skill:${skill}`} className="field" defaultValue="">
              <option value="">Not rated</option>
              {WORDS.map((word, index) => (
                <option key={word} value={index + 1}>
                  {index + 1}, {word}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
