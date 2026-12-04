import { describe, expect, it } from 'vitest';
import { resolvePartitionJoins, resolvePartitionJoinsAt } from './flag-decisions';

const partition = { Ref: 'AWS::Partition' };

describe('resolvePartitionJoins', () => {
  it('resolves a join of the partition and plain strings to the arn:aws literal', () => {
    expect(
      resolvePartitionJoins({
        Policy: { 'Fn::Join': ['', ['arn:', partition, ':iam::123456789012:policy/x']] },
        List: [{ 'Fn::Join': ['', ['arn:', partition, ':s3:::bucket/*']] }],
      }),
    ).toEqual({ Policy: 'arn:aws:iam::123456789012:policy/x', List: ['arn:aws:s3:::bucket/*'] });
  });

  it('leaves partition joins that contain other tokens alone', () => {
    const join = { 'Fn::Join': ['', ['arn:', partition, ':s3:::', { Ref: 'Bucket' }, '/*']] };
    expect(resolvePartitionJoins(join)).toEqual(join);
  });

  it('leaves joins without the partition, or with another separator, alone', () => {
    const plain = { 'Fn::Join': ['', ['arn:aws:', { Ref: 'AWS::Region' }]] };
    const separated = { 'Fn::Join': [':', ['arn', partition, 's3']] };
    expect(resolvePartitionJoins(plain)).toEqual(plain);
    expect(resolvePartitionJoins(separated)).toEqual(separated);
    expect(resolvePartitionJoins({ a: [1, 'x', null] })).toEqual({ a: [1, 'x', null] });
  });
});

describe('resolvePartitionJoinsAt', () => {
  it('resolves only at the given paths and leaves the input unchanged', () => {
    const join = { 'Fn::Join': ['', ['arn:', partition, ':s3:::b']] };
    const template = { Resources: { 'A/B': { P: join, Q: join } } };
    expect(resolvePartitionJoinsAt(template, ['~ /Resources/A~1B/P'])).toEqual({
      Resources: { 'A/B': { P: 'arn:aws:s3:::b', Q: join } },
    });
    expect(template.Resources['A/B'].P).toBe(join);
    expect(() => resolvePartitionJoinsAt(template, ['~ /Resources/missing'])).toThrow(/No value/);
  });
});
