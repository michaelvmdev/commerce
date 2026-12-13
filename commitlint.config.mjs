// Conventional Commits (feat:, fix:, refactor:, test:, chore:, docs:…), en inglés.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'body-max-line-length': [1, 'always', 120],
  },
};
